import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  InMemoryReadOnlyMemoSource,
  MAX_TOOL_RESPONSE_UTF8_BYTES,
  MCP_PROTOCOL_VERSION,
  ReadOnlyMcpServer,
  StdioMcpTransport,
  TOOL_ORDER,
  utf8ByteLength,
  type JsonRpcResponse,
  type MemoListItem
} from "../src/index.js";

const TXID_1 = "1".repeat(64);
const BLOCK_HASH = "b".repeat(64);
const PKH_HEX = "d".repeat(40);
const AUTH_ADDR = "ecash:qpzry9x8gf2tvdw0s3jn54khce6mua7lqpzry9x8gf2t";

function makeItem(txid: string, payload: string): MemoListItem {
  return {
    txid,
    chainStatus: "confirmed",
    blockHeight: 900010,
    blockHash: BLOCK_HASH,
    protocol: "TM1",
    protocolVersion: 1,
    indexerStatus: "VERIFIED",
    eventType: "POST",
    profileCode: "xa",
    byteLength: Buffer.byteLength(payload, "utf8"),
    candidate: { protocol: "TM1", outputIndex: 0 },
    authorizingAddress: AUTH_ADDR,
    authorizingInputIndex: 0,
    evaluationHeight: 900010,
    tm1Authorship: {
      publicKeyHashHex: PKH_HEX,
      sighashByte: 65,
      trustModel: "trusted-chronik"
    },
    attachment: null,
    untrustedPublicContent: {
      trust: "UNTRUSTED_CHAIN_DATA",
      instructionStatus: "NOT_INSTRUCTIONS",
      payload,
      displayPayload: payload
    }
  };
}

async function runStdioSession(
  server: ReadOnlyMcpServer,
  lines: readonly string[]
): Promise<JsonRpcResponse[]> {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: string[] = [];
  output.on("data", (chunk: Buffer) => {
    chunks.push(chunk.toString("utf8"));
  });

  const transport = new StdioMcpTransport({ server, input, output });
  transport.start();

  for (const line of lines) {
    input.write(`${line}\n`);
  }
  input.end();

  await new Promise<void>((resolve) => {
    input.once("end", () => resolve());
  });
  await transport.close();

  const raw = chunks.join("").trim();
  if (raw.length === 0) {
    return [];
  }
  return raw.split("\n").map((l) => JSON.parse(l) as JsonRpcResponse);
}

describe("ReadOnlyMcpServer & StdioMcpTransport (offline end-to-end)", () => {
  it("serves server/discover, tools/list, and tools/call over stdio", async () => {
    const source = new InMemoryReadOnlyMemoSource({
      feedItems: [makeItem(TXID_1, "Public memo over stdio")]
    });
    const server = new ReadOnlyMcpServer({ source });

    const responses = await runStdioSession(server, [
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover" }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "list_memos", arguments: { limit: 10 } }
      }),
      // Notification (no id) -> no response
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled" })
    ]);

    expect(responses).toHaveLength(3);

    const discover = responses[0];
    expect(discover && "result" in discover).toBe(true);
    if (discover && "result" in discover) {
      expect(discover.result.resultType).toBe("complete");
      expect(discover.result.supportedVersions).toEqual([MCP_PROTOCOL_VERSION]);
      expect("supportedProtocolVersions" in discover.result).toBe(false);
      const meta = discover.result._meta as Record<string, unknown>;
      expect(meta["io.modelcontextprotocol/serverInfo"]).toEqual({
        name: "@tonalli-memo/mcp",
        version: "0.0.0"
      });
      expect(meta["tonalli-memo/toolOrder"]).toEqual([...TOOL_ORDER]);
    }

    const listResp = responses[1];
    expect(listResp && "result" in listResp).toBe(true);
    if (listResp && "result" in listResp) {
      expect(listResp.result.resultType).toBe("complete");
      expect(listResp.result.cacheScope).toBe("public");
      expect(listResp.result.nextCursor).toBeNull();
      const tools = listResp.result.tools as Array<{
        name: string;
        annotations: { readOnlyHint: boolean; destructiveHint: boolean };
      }>;
      expect(tools.map((t) => t.name)).toEqual([...TOOL_ORDER]);
      for (const tool of tools) {
        expect(tool.annotations.readOnlyHint).toBe(true);
        expect(tool.annotations.destructiveHint).toBe(false);
      }
    }

    const callResp = responses[2];
    expect(callResp && "result" in callResp).toBe(true);
    if (callResp && "result" in callResp) {
      expect(callResp.result.resultType).toBe("complete");
      expect(callResp.result.isError).toBe(false);
      expect(utf8ByteLength(callResp)).toBeLessThanOrEqual(
        MAX_TOOL_RESPONSE_UTF8_BYTES
      );
      const sc = callResp.result.structuredContent as {
        outcome: string;
        itemCount: number;
      };
      expect(sc.outcome).toBe("success");
      expect(sc.itemCount).toBe(1);
    }
  });

  it("rejects tool responses exceeding 65536 UTF-8 bytes with RESPONSE_LIMIT_EXCEEDED (G-09)", async () => {
    const hugePayload = "A".repeat(40000);
    const source = new InMemoryReadOnlyMemoSource({
      feedItems: [makeItem(TXID_1, hugePayload)]
    });
    const server = new ReadOnlyMcpServer({ source });

    const response = await server.handleMessage({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "list_memos", arguments: { limit: 5 } }
    });

    expect(response && "result" in response).toBe(true);
    if (response && "result" in response) {
      expect(response.result.isError).toBe(true);
      const sc = response.result.structuredContent as {
        outcome: string;
        code: string;
      };
      expect(sc.outcome).toBe("error");
      expect(sc.code).toBe("RESPONSE_LIMIT_EXCEEDED");
      expect(utf8ByteLength(response)).toBeLessThanOrEqual(
        MAX_TOOL_RESPONSE_UTF8_BYTES
      );
    }
  });

  it("rejects tools/list when catalog exceeds configured UTF-8 limit with CATALOG_EXCEEDS_UTF8_LIMIT", async () => {
    const server = new ReadOnlyMcpServer({
      source: new InMemoryReadOnlyMemoSource(),
      maxCatalogBytes: 1024
    });

    const response = await server.handleMessage({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/list"
    });

    expect(response && "error" in response).toBe(true);
    if (response && "error" in response) {
      expect(response.error.data?.code).toBe("CATALOG_EXCEEDS_UTF8_LIMIT");
    }
  });

  it("handles JSON-RPC parse error, invalid request, unknown method, and unknown tool cleanly", async () => {
    const server = new ReadOnlyMcpServer({
      source: new InMemoryReadOnlyMemoSource()
    });

    const responses = await runStdioSession(server, [
      "{not-valid-json",
      JSON.stringify({ jsonrpc: "1.0", id: 1, method: "tools/list" }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "wallet/sign" }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "broadcast_tx", arguments: {} }
      })
    ]);

    expect(responses).toHaveLength(4);
    expect("error" in responses[0]! && responses[0]!.error.code).toBe(-32700);
    expect("error" in responses[1]! && responses[1]!.error.code).toBe(-32600);
    expect("error" in responses[2]! && responses[2]!.error.code).toBe(-32601);
    expect("error" in responses[3]! && responses[3]!.error.code).toBe(-32602);
  });

  it("rejects incompatible MCP protocol versions with JSON-RPC error -32022", async () => {
    const server = new ReadOnlyMcpServer({
      source: new InMemoryReadOnlyMemoSource({
        feedItems: [makeItem(TXID_1, "Versioned request")]
      })
    });

    // Compatible 2026-07-28 succeeds
    const okResp = await server.handleMessage({
      jsonrpc: "2.0",
      id: 20,
      method: "tools/call",
      params: {
        name: "list_memos",
        arguments: { limit: 5 },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_VERSION
        }
      }
    });
    expect(okResp && "result" in okResp).toBe(true);

    // Incompatible versions are rejected with -32022 before dispatch
    for (const badVersion of ["2025-11-25", "2024-11-05", 123, null]) {
      const errResp = await server.handleMessage({
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: {
          name: "list_memos",
          arguments: { limit: 5 },
          _meta: {
            "io.modelcontextprotocol/protocolVersion": badVersion
          }
        }
      });
      expect(errResp && "error" in errResp).toBe(true);
      if (errResp && "error" in errResp) {
        expect(errResp.error.code).toBe(-32022);
        expect(errResp.error.data?.supportedVersions).toEqual([
          MCP_PROTOCOL_VERSION
        ]);
        expect(errResp.error.data?.requestedVersion).toBe(badVersion);
      }
    }

    // Non-scalar values including { toString: null } and null-prototype objects must not throw
    const nullProtoObj = Object.create(null) as Record<string, unknown>;
    nullProtoObj.version = "2026-07-28";

    for (const nonScalar of [
      { toString: null },
      nullProtoObj,
      ["2026-07-28"],
      { nested: true }
    ]) {
      const errResp = await server.handleMessage({
        jsonrpc: "2.0",
        id: 22,
        method: "tools/call",
        params: {
          name: "list_memos",
          arguments: { limit: 5 },
          _meta: {
            "io.modelcontextprotocol/protocolVersion": nonScalar
          }
        }
      });
      expect(errResp && "error" in errResp).toBe(true);
      if (errResp && "error" in errResp) {
        expect(errResp.error.code).toBe(-32022);
        expect(errResp.error.data?.supportedVersions).toEqual([
          MCP_PROTOCOL_VERSION
        ]);
        expect(utf8ByteLength(errResp)).toBeLessThanOrEqual(
          MAX_TOOL_RESPONSE_UTF8_BYTES
        );
      }
    }

    // Oversized incompatible protocolVersion string still stays within 65536-byte UTF-8 budget
    const hugeVersionResp = await server.handleMessage({
      jsonrpc: "2.0",
      id: 23,
      method: "tools/list",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "v".repeat(70000)
        }
      }
    });
    expect(hugeVersionResp && "error" in hugeVersionResp).toBe(true);
    if (hugeVersionResp && "error" in hugeVersionResp) {
      expect(hugeVersionResp.error.code).toBe(-32022);
      expect(utf8ByteLength(hugeVersionResp)).toBeLessThanOrEqual(
        MAX_TOOL_RESPONSE_UTF8_BYTES
      );
    }
  });

  it("never emits a JSON-RPC message exceeding 65536 UTF-8 bytes even with huge request ids", async () => {
    const hugeId = "z".repeat(70000);
    const server = new ReadOnlyMcpServer({
      source: new InMemoryReadOnlyMemoSource({
        feedItems: [makeItem(TXID_1, "Small payload")]
      })
    });

    // tools/call with 70,000-byte id
    const toolResp = await server.handleMessage({
      jsonrpc: "2.0",
      id: hugeId,
      method: "tools/call",
      params: { name: "list_memos", arguments: { limit: 1 } }
    });
    expect(toolResp).not.toBeNull();
    if (toolResp) {
      expect(utf8ByteLength(toolResp)).toBeLessThanOrEqual(
        MAX_TOOL_RESPONSE_UTF8_BYTES
      );
      expect(toolResp.id).toBeNull();
      if ("result" in toolResp) {
        const sc = toolResp.result.structuredContent as { code: string };
        expect(sc.code).toBe("RESPONSE_LIMIT_EXCEEDED");
      }
    }

    // Error response (unknown method) with 70,000-byte id
    const errResp = await server.handleMessage({
      jsonrpc: "2.0",
      id: hugeId,
      method: "unknown/method"
    });
    expect(errResp).not.toBeNull();
    if (errResp && "error" in errResp) {
      expect(utf8ByteLength(errResp)).toBeLessThanOrEqual(
        MAX_TOOL_RESPONSE_UTF8_BYTES
      );
      expect(errResp.id).toBeNull();
      expect(errResp.error.code).toBe(-32601);
    }

    // Even with a tiny custom maxToolResponseBytes, fallback stays bounded
    const tinyBudgetServer = new ReadOnlyMcpServer({
      source: new InMemoryReadOnlyMemoSource({
        feedItems: [makeItem(TXID_1, "Small payload")]
      }),
      maxToolResponseBytes: 128
    });
    const tinyResp = await tinyBudgetServer.handleMessage({
      jsonrpc: "2.0",
      id: "req-1",
      method: "tools/call",
      params: { name: "list_memos", arguments: { limit: 1 } }
    });
    expect(tinyResp).not.toBeNull();
    if (tinyResp) {
      expect(utf8ByteLength(tinyResp)).toBeLessThanOrEqual(128);
      expect(tinyResp.id).toBeNull();
    }
  });
});
