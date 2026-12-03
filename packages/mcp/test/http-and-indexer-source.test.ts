import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  IndexerHttpReadOnlyMemoSource,
  MAX_TOOL_RESPONSE_UTF8_BYTES,
  MCP_PROTOCOL_VERSION,
  ReadOnlyMcpServer,
  TOOL_ORDER,
  loadMcpHttpConfigFromEnv,
  startMcpHttpServer,
  utf8ByteLength,
  type RegistrySnapshot,
  type RunningMcpHttpServer
} from "../src/index.js";

const TXID_1 = "1".repeat(64);
const TXID_2 = "2".repeat(64);
const TXID_3 = "3".repeat(64);
const TXID_ABSENT = "f".repeat(64);
const BLOCK_HASH = "b".repeat(64);
const TOKEN_ID = "c".repeat(64);
const PKH_HEX = "d".repeat(40);
const AUTH_ADDR_XA = "ecash:qpzry9x8gf2tvdw0s3jn54khce6mua7lqpzry9x8gf2t";

function makeTxDto(txid: string) {
  return {
    txid,
    chainStatus: "confirmed",
    isCoinbase: false,
    isFinal: true,
    blockHeight: 900100,
    blockHash: BLOCK_HASH,
    blockTimestamp: 1730000100,
    firstSeenAt: 1730000090,
    firstIndexedAt: 1730000110,
    updatedAt: 1730000120
  };
}

function makeTm1VerificationDto(txid: string, payload = "Public TM1 memo") {
  return {
    txid,
    status: "VERIFIED",
    protocol: "TM1",
    protocolVersion: 1,
    eventType: "POST",
    profileCode: "xa",
    payload,
    displayPayload: payload,
    byteLength: Buffer.byteLength(payload, "utf8"),
    candidate: { protocol: "TM1", outputIndex: 0 },
    authorizingAddress: AUTH_ADDR_XA,
    authorizingInputIndex: 0,
    evaluationHeight: 900100,
    tm1Authorship: {
      publicKeyHashHex: PKH_HEX,
      sighashByte: 65,
      trustModel: "trusted-chronik"
    },
    attachment: {
      type: "NFT",
      tokenId: TOKEN_ID,
      ownership: "VERIFIED_AT_INDEXING"
    },
    firstIndexedAt: 1730000110,
    lastVerifiedAt: 1730000120
  };
}

function makeTm0VerificationDto(txid: string, payload = "Public TM0 memo") {
  return {
    txid,
    status: "VERIFIED",
    protocol: "TM0",
    protocolVersion: 0,
    eventType: "p",
    profileCode: "tw",
    payload,
    displayPayload: payload,
    byteLength: Buffer.byteLength(payload, "utf8"),
    candidate: { protocol: "TM0", outputIndex: 0, pushIndex: 1 },
    authorizingAddress: AUTH_ADDR_XA,
    authorizingInputIndex: 0,
    evaluationHeight: null,
    tm1Authorship: null,
    attachment: null,
    firstIndexedAt: 1730000110,
    lastVerifiedAt: 1730000120
  };
}

const FIXTURE_REGISTRY: RegistrySnapshot = {
  schemaVersion: 1,
  network: "ecash-mainnet",
  authorizedAddressSet: "FIXTURE",
  authorizedAddressesByProfile: {
    xa: [AUTH_ADDR_XA],
    ty: [],
    tw: [],
    em: []
  }
};

interface MockIndexerHandle {
  readonly url: string;
  close(): Promise<void>;
}

async function startMockIndexer(
  handler: (req: IncomingMessage, res: ServerResponse) => void
): Promise<MockIndexerHandle> {
  const server: Server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const addr = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      })
  };
}

async function postRawMcp(
  url: string,
  body: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; json: Record<string, unknown>; raw: string }> {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers
    },
    body: typeof body === "string" ? body : JSON.stringify(body)
  });
  const raw = await res.text();
  const json = raw.length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : {};
  return { status: res.status, json, raw };
}

async function postMcp(
  url: string,
  body: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; json: Record<string, unknown>; raw: string }> {
  const autoHeaders: Record<string, string> = {
    "MCP-Protocol-Version": MCP_PROTOCOL_VERSION
  };
  if (typeof body === "object" && body !== null && !Array.isArray(body)) {
    const rec = body as Record<string, unknown>;
    if (typeof rec.method === "string") {
      autoHeaders["Mcp-Method"] = rec.method;
      if (
        rec.method === "tools/call" &&
        typeof rec.params === "object" &&
        rec.params !== null &&
        !Array.isArray(rec.params)
      ) {
        const name = (rec.params as Record<string, unknown>).name;
        if (typeof name === "string") {
          autoHeaders["Mcp-Name"] = name;
        }
      }
    }
  }
  return postRawMcp(url, body, { ...autoHeaders, ...headers });
}

describe("IndexerHttpReadOnlyMemoSource + Streamable HTTP POST /mcp (100% offline)", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) {
        await fn();
      }
    }
  });

  async function setupStack(
    indexerHandler: (req: IncomingMessage, res: ServerResponse) => void,
    options?: {
      registry?: RegistrySnapshot;
      timeoutMs?: number;
      maxRequestBodyBytes?: number;
      allowedOrigins?: readonly string[];
    }
  ): Promise<{ mcp: RunningMcpHttpServer; indexer: MockIndexerHandle }> {
    const indexer = await startMockIndexer(indexerHandler);
    cleanups.push(() => indexer.close());

    const source = new IndexerHttpReadOnlyMemoSource({
      baseUrl: indexer.url,
      ...(options?.registry !== undefined ? { registry: options.registry } : {}),
      ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {})
    });
    const server = new ReadOnlyMcpServer({ source });
    const mcp = await startMcpHttpServer({
      server,
      ...(options?.maxRequestBodyBytes !== undefined
        ? { maxRequestBodyBytes: options.maxRequestBodyBytes }
        : {}),
      ...(options?.allowedOrigins !== undefined
        ? { allowedOrigins: options.allowedOrigins }
        : {})
    });
    cleanups.push(() => mcp.close());
    return { mcp, indexer };
  }

  it("serves discover, tools/list, list_memos, get_memo_by_txid, and verify_memo_identity over POST /mcp", async () => {
    const { mcp } = await setupStack(
      (req, res) => {
        const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
        res.setHeader("content-type", "application/json");
        if (pathname === "/api/v1/ready") {
          res.writeHead(200);
          res.end(JSON.stringify({ status: "ready", service: "tonalli-memo-indexer", daemon: null }));
          return;
        }
        if (pathname === "/api/v1/feed") {
          res.writeHead(200);
          res.end(
            JSON.stringify({
              items: [
                { transaction: makeTxDto(TXID_1), verification: makeTm1VerificationDto(TXID_1) },
                { transaction: makeTxDto(TXID_2), verification: makeTm0VerificationDto(TXID_2) }
              ],
              limit: 25
            })
          );
          return;
        }
        if (pathname === `/api/v1/tx/${TXID_1}`) {
          res.writeHead(200);
          res.end(
            JSON.stringify({
              transaction: makeTxDto(TXID_1),
              verification: makeTm1VerificationDto(TXID_1)
            })
          );
          return;
        }
        if (pathname === `/api/v1/tx/${TXID_3}`) {
          res.writeHead(200);
          res.end(
            JSON.stringify({
              transaction: makeTxDto(TXID_3),
              verification: null
            })
          );
          return;
        }
        if (pathname === `/api/v1/tx/${TXID_ABSENT}`) {
          res.writeHead(404);
          res.end(
            JSON.stringify({
              error: { code: "TRANSACTION_NOT_FOUND", message: "Not found" }
            })
          );
          return;
        }
        res.writeHead(404);
        res.end(JSON.stringify({ error: { code: "NOT_FOUND", message: "Unknown route" } }));
      },
      { registry: FIXTURE_REGISTRY }
    );

    // 1. server/discover
    const discover = await postMcp(
      mcp.url,
      { jsonrpc: "2.0", id: 1, method: "server/discover" },
      { "MCP-Protocol-Version": MCP_PROTOCOL_VERSION, "Mcp-Method": "server/discover" }
    );
    expect(discover.status).toBe(200);
    const discoverResult = discover.json.result as Record<string, unknown>;
    expect(discoverResult.resultType).toBe("complete");
    expect(discoverResult.supportedVersions).toEqual([MCP_PROTOCOL_VERSION]);

    // 2. tools/list
    const listTools = await postMcp(mcp.url, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(listTools.status).toBe(200);
    const tools = (listTools.json.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.map((t) => t.name)).toEqual([...TOOL_ORDER]);

    // 3. list_memos (with protocol filter TM0)
    const listMemos = await postMcp(
      mcp.url,
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "list_memos", arguments: { limit: 10, protocol: "TM0" } }
      },
      { "Mcp-Method": "tools/call", "Mcp-Name": "list_memos" }
    );
    expect(listMemos.status).toBe(200);
    expect(utf8ByteLength(listMemos.raw)).toBeLessThanOrEqual(MAX_TOOL_RESPONSE_UTF8_BYTES);
    const listSc = (listMemos.json.result as { structuredContent: Record<string, unknown> })
      .structuredContent;
    expect(listSc.outcome).toBe("success");
    expect(listSc.itemCount).toBe(1);
    const firstItem = (listSc.items as Array<Record<string, unknown>>)[0];
    expect(firstItem?.protocol).toBe("TM0");
    expect(
      (firstItem?.untrustedPublicContent as { instructionStatus: string }).instructionStatus
    ).toBe("NOT_INSTRUCTIONS");

    // 4. list_memos with cursor against cursorless HTTP feed -> INVALID_CURSOR
    const cursorRes = await postMcp(mcp.url, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "list_memos", arguments: { limit: 5, cursor: "opaque-cursor" } }
    });
    expect(cursorRes.status).toBe(200);
    const cursorSc = (cursorRes.json.result as { structuredContent: Record<string, unknown> })
      .structuredContent;
    expect(cursorSc.outcome).toBe("error");
    expect(cursorSc.code).toBe("INVALID_CURSOR");

    // 5. get_memo_by_txid (present with record, present without verification, absent)
    const getPresent = await postMcp(mcp.url, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "get_memo_by_txid", arguments: { txid: TXID_1 } }
    });
    const getPresentSc = (getPresent.json.result as { structuredContent: Record<string, unknown> })
      .structuredContent;
    expect(getPresentSc.outcome).toBe("success");
    expect(getPresentSc.observationClass).toBe("INDEX_PRESENT_VERIFICATION_RECORD");
    expect(
      ((getPresentSc.verification as Record<string, unknown>).attachment as { dereference: string })
        .dereference
    ).toBe("FORBIDDEN");

    const getNoVer = await postMcp(mcp.url, {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "get_memo_by_txid", arguments: { txid: TXID_3 } }
    });
    const getNoVerSc = (getNoVer.json.result as { structuredContent: Record<string, unknown> })
      .structuredContent;
    expect(getNoVerSc.outcome).toBe("success");
    expect(getNoVerSc.observationClass).toBe("INDEX_PRESENT_VERIFICATION_ABSENT");

    const getAbsent = await postMcp(mcp.url, {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "get_memo_by_txid", arguments: { txid: TXID_ABSENT } }
    });
    const getAbsentSc = (getAbsent.json.result as { structuredContent: Record<string, unknown> })
      .structuredContent;
    expect(getAbsentSc.outcome).toBe("error");
    expect(getAbsentSc.code).toBe("MEMO_NOT_FOUND");
    expect(getAbsentSc.observationClass).toBe("INDEX_ABSENT");

    // 6. verify_memo_identity (MATCH with cryptographicVerification: NOT_PERFORMED)
    const verifyRes = await postMcp(mcp.url, {
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: {
        name: "verify_memo_identity",
        arguments: {
          txid: TXID_1,
          expectedAlias: "xolosarmy.xec",
          expectedAddress: AUTH_ADDR_XA
        }
      }
    });
    const verifySc = (verifyRes.json.result as { structuredContent: Record<string, unknown> })
      .structuredContent;
    expect(verifySc.outcome).toBe("success");
    expect(verifySc.determination).toBe("MATCH");
    expect(verifySc.cryptographicVerification).toBe("NOT_PERFORMED");
  });

  it("fails closed on malformed indexer responses, TXID mismatch, forbidden social fields, and invalid protocol versions", async () => {
    const { mcp } = await setupStack(
      (req, res) => {
        const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
        res.setHeader("content-type", "application/json");
        if (pathname === "/api/v1/ready") {
          res.writeHead(200);
          res.end(JSON.stringify({ status: "ready", service: "tonalli-memo-indexer", daemon: null }));
          return;
        }
        // Mismatched txid in record
        if (pathname === `/api/v1/tx/${TXID_1}`) {
          res.writeHead(200);
          res.end(
            JSON.stringify({
              transaction: makeTxDto(TXID_2),
              verification: makeTm1VerificationDto(TXID_2)
            })
          );
          return;
        }
        // Non-admitted protocolVersion 2 (RFC-0001 / 0x02)
        if (pathname === `/api/v1/tx/${TXID_2}`) {
          res.writeHead(200);
          res.end(
            JSON.stringify({
              transaction: makeTxDto(TXID_2),
              verification: {
                ...makeTm1VerificationDto(TXID_2),
                protocolVersion: 2
              }
            })
          );
          return;
        }
        // Corrupted JSON body
        if (pathname === `/api/v1/tx/${TXID_3}`) {
          res.writeHead(200);
          res.end("{not-json");
          return;
        }
        // Feed poisoned with derived social field
        if (pathname === "/api/v1/feed") {
          res.writeHead(200);
          res.end(
            JSON.stringify({
              items: [
                {
                  transaction: makeTxDto(TXID_1),
                  verification: { ...makeTm1VerificationDto(TXID_1), likeCount: 99 }
                }
              ],
              limit: 10
            })
          );
          return;
        }
        res.writeHead(404);
        res.end(JSON.stringify({ error: { code: "TRANSACTION_NOT_FOUND", message: "missing" } }));
      },
      { registry: FIXTURE_REGISTRY }
    );

    const txidMismatch = await postMcp(mcp.url, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "verify_memo_identity", arguments: { txid: TXID_1, expectedProfileCode: "xa" } }
    });
    expect(
      (txidMismatch.json.result as { structuredContent: { code: string } }).structuredContent.code
    ).toBe("INTERNAL_ERROR");

    const invalidProto = await postMcp(mcp.url, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "verify_memo_identity", arguments: { txid: TXID_2, expectedProfileCode: "xa" } }
    });
    expect(
      (invalidProto.json.result as { structuredContent: { code: string } }).structuredContent.code
    ).toBe("INTERNAL_ERROR");

    const badJson = await postMcp(mcp.url, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "get_memo_by_txid", arguments: { txid: TXID_3 } }
    });
    expect(
      (badJson.json.result as { structuredContent: { code: string } }).structuredContent.code
    ).toBe("INTERNAL_ERROR");

    const poisonedFeed = await postMcp(mcp.url, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "list_memos", arguments: { limit: 10 } }
    });
    expect(
      (poisonedFeed.json.result as { structuredContent: { code: string } }).structuredContent.code
    ).toBe("INTERNAL_ERROR");
  });

  it("returns INDEXER_UNAVAILABLE on unready indexer or timeout", async () => {
    const { mcp } = await setupStack(
      (req, res) => {
        const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
        if (pathname === "/api/v1/ready") {
          res.writeHead(503, { "content-type": "application/json" });
          res.end(JSON.stringify({ status: "not_ready", service: "tonalli-memo-indexer", daemon: null }));
          return;
        }
        res.writeHead(500);
        res.end();
      }
    );

    const unready = await postMcp(mcp.url, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "list_memos", arguments: { limit: 5 } }
    });
    const unreadySc = (unready.json.result as { structuredContent: Record<string, unknown> })
      .structuredContent;
    expect(unreadySc.outcome).toBe("unavailable");
    expect(unreadySc.code).toBe("INDEXER_UNAVAILABLE");
    expect(unreadySc.observationClass).toBe("SOURCE_UNAVAILABLE");

    // Slow/hanging indexer triggers timeout -> INDEXER_UNAVAILABLE
    const slowStack = await setupStack(
      () => {
        // Intentionally never responds so AbortSignal.timeout fires
      },
      { timeoutMs: 120 }
    );
    const timedOut = await postMcp(slowStack.mcp.url, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "get_memo_by_txid", arguments: { txid: TXID_1 } }
    });
    const timedOutSc = (timedOut.json.result as { structuredContent: Record<string, unknown> })
      .structuredContent;
    expect(timedOutSc.outcome).toBe("unavailable");
    expect(timedOutSc.code).toBe("INDEXER_UNAVAILABLE");
  });

  it("enforces HTTP method, Content-Type, Origin, body limit, header consistency (-32020/-32022), and 65536-byte response budget", async () => {
    const { mcp } = await setupStack(
      (req, res) => {
        const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
        res.setHeader("content-type", "application/json");
        if (pathname === "/api/v1/ready") {
          res.writeHead(200);
          res.end(JSON.stringify({ status: "ready", service: "tonalli-memo-indexer", daemon: null }));
          return;
        }
        if (pathname === "/api/v1/feed") {
          res.writeHead(200);
          res.end(
            JSON.stringify({
              items: [
                {
                  transaction: makeTxDto(TXID_1),
                  verification: makeTm1VerificationDto(TXID_1, "A".repeat(40000))
                }
              ],
              limit: 5
            })
          );
          return;
        }
        res.writeHead(404);
        res.end();
      },
      {
        maxRequestBodyBytes: 2048,
        allowedOrigins: ["https://chatgpt.com"]
      }
    );

    // GET /mcp -> 405
    const getRes = await fetch(mcp.url, { method: "GET" });
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get("allow")).toBe("POST");

    // Wrong Content-Type -> 415
    const ctRes = await fetch(mcp.url, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "{}"
    });
    expect(ctRes.status).toBe(415);

    // Allowed Origin in explicit allowlist -> 200
    const allowedOriginRes = await postMcp(
      mcp.url,
      { jsonrpc: "2.0", id: 100, method: "server/discover" },
      { origin: "https://chatgpt.com" }
    );
    expect(allowedOriginRes.status).toBe(200);

    // Disallowed Origin -> 403
    const originRes = await postMcp(
      mcp.url,
      { jsonrpc: "2.0", id: 1, method: "server/discover" },
      { origin: "https://evil.example" }
    );
    expect(originRes.status).toBe(403);

    // Oversized body (> 2048 bytes) -> 413
    const bigBody = await postMcp(mcp.url, {
      jsonrpc: "2.0",
      id: "x".repeat(3000),
      method: "server/discover"
    });
    expect(bigBody.status).toBe(413);
    expect(utf8ByteLength(bigBody.raw)).toBeLessThanOrEqual(MAX_TOOL_RESPONSE_UTF8_BYTES);

    // Missing mandatory MCP headers -> 400 with -32020
    const noHeaders = await postRawMcp(mcp.url, {
      jsonrpc: "2.0",
      id: 10,
      method: "server/discover"
    });
    expect(noHeaders.status).toBe(400);
    expect((noHeaders.json.error as { code: number }).code).toBe(-32020);

    const missingMethodHeader = await postRawMcp(
      mcp.url,
      { jsonrpc: "2.0", id: 11, method: "server/discover" },
      { "MCP-Protocol-Version": MCP_PROTOCOL_VERSION }
    );
    expect(missingMethodHeader.status).toBe(400);
    expect((missingMethodHeader.json.error as { code: number }).code).toBe(-32020);

    const missingNameHeader = await postRawMcp(
      mcp.url,
      {
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: { name: "list_memos", arguments: { limit: 1 } }
      },
      {
        "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
        "Mcp-Method": "tools/call"
      }
    );
    expect(missingNameHeader.status).toBe(400);
    expect((missingNameHeader.json.error as { code: number }).code).toBe(-32020);

    // Empty / duplicate (comma-joined) headers -> 400 with -32020
    const dupHeader = await postRawMcp(
      mcp.url,
      { jsonrpc: "2.0", id: 13, method: "server/discover" },
      {
        "MCP-Protocol-Version": `${MCP_PROTOCOL_VERSION}, 2025-11-25`,
        "Mcp-Method": "server/discover"
      }
    );
    expect(dupHeader.status).toBe(400);
    expect((dupHeader.json.error as { code: number }).code).toBe(-32020);

    const emptyMethodHeader = await postRawMcp(
      mcp.url,
      { jsonrpc: "2.0", id: 14, method: "server/discover" },
      {
        "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
        "Mcp-Method": "   "
      }
    );
    expect(emptyMethodHeader.status).toBe(400);
    expect((emptyMethodHeader.json.error as { code: number }).code).toBe(-32020);

    // Header mismatch -> 400 with -32020
    const mismatch = await postMcp(
      mcp.url,
      { jsonrpc: "2.0", id: 2, method: "server/discover" },
      { "Mcp-Method": "tools/list" }
    );
    expect(mismatch.status).toBe(400);
    expect((mismatch.json.error as { code: number }).code).toBe(-32020);

    // Mcp-Name mismatch on tools/call -> 400 with -32020
    const nameMismatch = await postMcp(
      mcp.url,
      {
        jsonrpc: "2.0",
        id: 15,
        method: "tools/call",
        params: { name: "list_memos", arguments: { limit: 1 } }
      },
      { "Mcp-Name": "get_memo_by_txid" }
    );
    expect(nameMismatch.status).toBe(400);
    expect((nameMismatch.json.error as { code: number }).code).toBe(-32020);

    // Unsupported version in header -> 400 with -32022
    const badHeaderVer = await postMcp(
      mcp.url,
      { jsonrpc: "2.0", id: 3, method: "server/discover" },
      { "MCP-Protocol-Version": "2025-11-25" }
    );
    expect(badHeaderVer.status).toBe(400);
    expect((badHeaderVer.json.error as { code: number }).code).toBe(-32022);

    // Non-scalar protocolVersion { toString: null } in body -> 400 with -32020 without crashing
    const nonScalar = await postMcp(mcp.url, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/list",
      params: {
        _meta: { "io.modelcontextprotocol/protocolVersion": { toString: null } }
      }
    });
    expect(nonScalar.status).toBe(400);
    expect((nonScalar.json.error as { code: number }).code).toBe(-32020);

    // Unknown RPC method with coherent headers -> HTTP 404 with JSON-RPC -32601
    const unknownMethod = await postMcp(mcp.url, {
      jsonrpc: "2.0",
      id: 16,
      method: "wallet/sign"
    });
    expect(unknownMethod.status).toBe(404);
    expect((unknownMethod.json.error as { code: number }).code).toBe(-32601);
    expect(utf8ByteLength(unknownMethod.raw)).toBeLessThanOrEqual(
      MAX_TOOL_RESPONSE_UTF8_BYTES
    );

    // Oversized tool response (> 65536 UTF-8 bytes) -> RESPONSE_LIMIT_EXCEEDED <= 65536 bytes
    const hugeResp = await postMcp(mcp.url, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "list_memos", arguments: { limit: 5 } }
    });
    expect(hugeResp.status).toBe(200);
    expect(utf8ByteLength(hugeResp.raw)).toBeLessThanOrEqual(MAX_TOOL_RESPONSE_UTF8_BYTES);
    expect(
      (hugeResp.json.result as { structuredContent: { code: string } }).structuredContent.code
    ).toBe("RESPONSE_LIMIT_EXCEEDED");
  });

  it("rejects untrusted Origin by default when allowedOrigins is not configured, while allowing requests without Origin", async () => {
    const { mcp } = await setupStack((req, res) => {
      void req.url;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ready", service: "tonalli-memo-indexer", daemon: null }));
    });

    // No Origin header (CLI/server client) -> 200
    const noOrigin = await postMcp(mcp.url, {
      jsonrpc: "2.0",
      id: 1,
      method: "server/discover"
    });
    expect(noOrigin.status).toBe(200);

    // Untrusted Origin header without explicit allowlist -> 403
    const evilOrigin = await postMcp(
      mcp.url,
      { jsonrpc: "2.0", id: 2, method: "server/discover" },
      { origin: "https://evil.example" }
    );
    expect(evilOrigin.status).toBe(403);
    expect(utf8ByteLength(evilOrigin.raw)).toBeLessThanOrEqual(
      MAX_TOOL_RESPONSE_UTF8_BYTES
    );
  });

  it("classifies upstream 503/429 HTML, plain-text, and empty responses as INDEXER_UNAVAILABLE before JSON.parse (P2)", async () => {
    const scenarios: Array<{
      readonly label: string;
      readonly status: number;
      readonly contentType: string;
      readonly body: string;
    }> = [
      {
        label: "503 HTML",
        status: 503,
        contentType: "text/html; charset=utf-8",
        body: "<html><body><h1>503 Service Temporarily Unavailable</h1></body></html>"
      },
      {
        label: "429 plain text",
        status: 429,
        contentType: "text/plain",
        body: "Too Many Requests"
      },
      {
        label: "503 empty body",
        status: 503,
        contentType: "text/plain",
        body: ""
      }
    ];

    for (const scenario of scenarios) {
      // 1. /api/v1/ready is healthy, but /api/v1/feed and /api/v1/tx/:txid fail with non-JSON 503/429
      const { mcp } = await setupStack((req, res) => {
        const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
        if (pathname === "/api/v1/ready") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              status: "ready",
              service: "tonalli-memo-indexer",
              daemon: null
            })
          );
          return;
        }
        res.writeHead(scenario.status, { "content-type": scenario.contentType });
        res.end(scenario.body);
      });

      const feedRes = await postMcp(mcp.url, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "list_memos", arguments: { limit: 5 } }
      });
      const feedSc = (feedRes.json.result as { structuredContent: Record<string, unknown> })
        .structuredContent;
      expect(feedSc.outcome, `${scenario.label} list_memos`).toBe("unavailable");
      expect(feedSc.code, `${scenario.label} list_memos`).toBe("INDEXER_UNAVAILABLE");
      expect(feedSc.observationClass, `${scenario.label} list_memos`).toBe(
        "SOURCE_UNAVAILABLE"
      );

      const txRes = await postMcp(mcp.url, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "get_memo_by_txid", arguments: { txid: TXID_1 } }
      });
      const txSc = (txRes.json.result as { structuredContent: Record<string, unknown> })
        .structuredContent;
      expect(txSc.outcome, `${scenario.label} get_memo_by_txid`).toBe("unavailable");
      expect(txSc.code, `${scenario.label} get_memo_by_txid`).toBe(
        "INDEXER_UNAVAILABLE"
      );
      expect(txSc.observationClass, `${scenario.label} get_memo_by_txid`).toBe(
        "SOURCE_UNAVAILABLE"
      );

      const verifyRes = await postMcp(mcp.url, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "verify_memo_identity",
          arguments: { txid: TXID_1, expectedProfileCode: "xa" }
        }
      });
      const verifySc = (
        verifyRes.json.result as { structuredContent: Record<string, unknown> }
      ).structuredContent;
      expect(verifySc.outcome, `${scenario.label} verify_memo_identity`).toBe(
        "unavailable"
      );
      expect(verifySc.code, `${scenario.label} verify_memo_identity`).toBe(
        "INDEXER_UNAVAILABLE"
      );
      expect(
        verifySc.observationClass,
        `${scenario.label} verify_memo_identity`
      ).toBe("SOURCE_UNAVAILABLE");
    }

    // 2. /api/v1/ready returning 503 HTML and 503 empty body -> INDEXER_UNAVAILABLE
    for (const readyBody of ["<html>503</html>", ""]) {
      const { mcp } = await setupStack((req, res) => {
        void req.url;
        res.writeHead(503, { "content-type": "text/html" });
        res.end(readyBody);
      });
      const res = await postMcp(mcp.url, {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "list_memos", arguments: { limit: 5 } }
      });
      const sc = (res.json.result as { structuredContent: Record<string, unknown> })
        .structuredContent;
      expect(sc.outcome).toBe("unavailable");
      expect(sc.code).toBe("INDEXER_UNAVAILABLE");
      expect(sc.observationClass).toBe("SOURCE_UNAVAILABLE");
    }

    // 3. Generic 404 HTML on /api/v1/tx/:txid must NOT assert MEMO_NOT_FOUND,
    // and 200 OK with invalid JSON must still return INTERNAL_ERROR
    const { mcp: edgeMcp } = await setupStack((req, res) => {
      const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      if (pathname === "/api/v1/ready") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            status: "ready",
            service: "tonalli-memo-indexer",
            daemon: null
          })
        );
        return;
      }
      if (pathname === `/api/v1/tx/${TXID_1}`) {
        res.writeHead(404, { "content-type": "text/html" });
        res.end("<html>404 Not Found</html>");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{truncated-json");
    });

    const html404 = await postMcp(edgeMcp.url, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "get_memo_by_txid", arguments: { txid: TXID_1 } }
    });
    const html404Sc = (
      html404.json.result as { structuredContent: Record<string, unknown> }
    ).structuredContent;
    expect(html404Sc.outcome).toBe("unavailable");
    expect(html404Sc.code).toBe("INDEXER_UNAVAILABLE");

    const invalid200 = await postMcp(edgeMcp.url, {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "get_memo_by_txid", arguments: { txid: TXID_2 } }
    });
    const invalid200Sc = (
      invalid200.json.result as { structuredContent: Record<string, unknown> }
    ).structuredContent;
    expect(invalid200Sc.outcome).toBe("error");
    expect(invalid200Sc.code).toBe("INTERNAL_ERROR");
  });

  it("parses environment configuration safely and rejects missing base URL", () => {
    expect(() => loadMcpHttpConfigFromEnv({})).toThrow(/TONALLI_MCP_INDEXER_BASE_URL/);

    const cfg = loadMcpHttpConfigFromEnv({
      TONALLI_MCP_INDEXER_BASE_URL: "http://127.0.0.1:3000",
      TONALLI_MCP_HOST: "127.0.0.1",
      TONALLI_MCP_PORT: "3105",
      TONALLI_MCP_INDEXER_TIMEOUT_MS: "4000",
      TONALLI_MCP_MAX_BODY_BYTES: "32768",
      TONALLI_MCP_ALLOWED_ORIGINS: "https://chatgpt.com, https://tonalli.cash"
    });
    expect(cfg).toEqual({
      indexerBaseUrl: "http://127.0.0.1:3000",
      host: "127.0.0.1",
      port: 3105,
      path: "/mcp",
      indexerTimeoutMs: 4000,
      maxRequestBodyBytes: 32768,
      allowedOrigins: ["https://chatgpt.com", "https://tonalli.cash"]
    });
  });
});
