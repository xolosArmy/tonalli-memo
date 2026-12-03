import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from "node:http";
import type { AddressInfo } from "node:net";
import {
  MAX_TOOL_RESPONSE_UTF8_BYTES,
  MCP_PROTOCOL_VERSION
} from "./constants.js";
import { guardToolResponseBudget } from "./guards.js";
import type { ReadOnlyMcpServer } from "./server.js";
import type { JsonRpcResponse } from "./types.js";

const DEFAULT_MCP_PATH = "/mcp";
const DEFAULT_MAX_REQUEST_BODY_BYTES = 65_536;
const HEADER_MISMATCH_CODE = -32020;
const UNSUPPORTED_PROTOCOL_VERSION_CODE = -32022;
const PROTOCOL_VERSION_META_KEY = "io.modelcontextprotocol/protocolVersion";

export interface StreamableHttpMcpOptions {
  readonly server: ReadOnlyMcpServer;
  readonly path?: string;
  readonly maxRequestBodyBytes?: number;
  readonly maxResponseBytes?: number;
  readonly allowedOrigins?: readonly string[];
}

export interface McpHttpServerConfig {
  readonly indexerBaseUrl: string;
  readonly host: string;
  readonly port: number;
  readonly path: string;
  readonly indexerTimeoutMs: number;
  readonly maxRequestBodyBytes: number;
  readonly allowedOrigins: readonly string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type StrictHeaderResult =
  | { readonly kind: "ok"; readonly value: string }
  | { readonly kind: "missing" }
  | { readonly kind: "invalid" };

function readStrictSingleHeader(
  req: IncomingMessage,
  name: string
): StrictHeaderResult {
  const raw = req.headers[name.toLowerCase()];
  if (raw === undefined) {
    return { kind: "missing" };
  }
  if (Array.isArray(raw)) {
    return { kind: "invalid" };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.includes(",")) {
    return { kind: "invalid" };
  }
  return { kind: "ok", value: trimmed };
}

function getSingleHeader(
  req: IncomingMessage,
  name: string
): string | undefined {
  const raw = req.headers[name.toLowerCase()];
  if (typeof raw === "string") {
    return raw.trim();
  }
  if (Array.isArray(raw) && raw.length > 0) {
    return raw[0]?.trim();
  }
  return undefined;
}

function isJsonContentType(contentType: string | undefined): boolean {
  if (!contentType) {
    return false;
  }
  const mediaType = contentType.split(";")[0]?.trim().toLowerCase();
  return mediaType === "application/json";
}

function isValidRequestId(value: unknown): value is string | number | null {
  return (
    value === null ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function writeBoundedJsonRpc(
  res: ServerResponse,
  statusCode: number,
  payload: JsonRpcResponse,
  maxBytes: number,
  extraHeaders?: Readonly<Record<string, string>>
): void {
  let finalPayload: JsonRpcResponse = payload;
  if (!guardToolResponseBudget(finalPayload, maxBytes).ok) {
    if ("error" in finalPayload) {
      const nullIdPayload: JsonRpcResponse = {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: finalPayload.error.code,
          message: finalPayload.error.message
        }
      };
      finalPayload = guardToolResponseBudget(nullIdPayload, maxBytes).ok
        ? nullIdPayload
        : {
            jsonrpc: "2.0",
            id: null,
            error: {
              code: -32603,
              message: "RESPONSE_LIMIT_EXCEEDED"
            }
          };
    } else {
      finalPayload = {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32603,
          message: "RESPONSE_LIMIT_EXCEEDED"
        }
      };
    }
  }

  const body = JSON.stringify(finalPayload);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": String(Buffer.byteLength(body, "utf8")),
    ...extraHeaders
  });
  res.end(body);
}

type BodyReadResult =
  | { readonly kind: "OK"; readonly text: string }
  | { readonly kind: "TOO_LARGE" }
  | { readonly kind: "ABORTED" };

function readBoundedBody(
  req: IncomingMessage,
  maxBytes: number
): Promise<BodyReadResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const finish = (result: BodyReadResult) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };

    req.on("data", (chunk: Buffer | string) => {
      if (settled) {
        return;
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        req.pause();
        finish({ kind: "TOO_LARGE" });
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => {
      finish({ kind: "OK", text: Buffer.concat(chunks).toString("utf8") });
    });

    req.on("error", () => {
      finish({ kind: "ABORTED" });
    });
  });
}

function validateMcpHeadersAgainstBody(
  req: IncomingMessage,
  body: unknown
): JsonRpcResponse | null {
  const reqId =
    isPlainObject(body) && isValidRequestId(body.id) ? body.id : null;

  const headerProtocolVersion = readStrictSingleHeader(
    req,
    "mcp-protocol-version"
  );
  if (headerProtocolVersion.kind !== "ok") {
    return {
      jsonrpc: "2.0",
      id: reqId,
      error: {
        code: HEADER_MISMATCH_CODE,
        message:
          "HeaderMismatch: MCP-Protocol-Version header is required and must be a single non-empty value."
      }
    };
  }

  if (
    isPlainObject(body) &&
    isPlainObject(body.params) &&
    isPlainObject(body.params._meta) &&
    PROTOCOL_VERSION_META_KEY in body.params._meta
  ) {
    const bodyVersion = body.params._meta[PROTOCOL_VERSION_META_KEY];
    if (bodyVersion !== headerProtocolVersion.value) {
      return {
        jsonrpc: "2.0",
        id: reqId,
        error: {
          code: HEADER_MISMATCH_CODE,
          message:
            "HeaderMismatch: MCP-Protocol-Version does not match body metadata."
        }
      };
    }
  }

  if (headerProtocolVersion.value !== MCP_PROTOCOL_VERSION) {
    return {
      jsonrpc: "2.0",
      id: reqId,
      error: {
        code: UNSUPPORTED_PROTOCOL_VERSION_CODE,
        message: "Unsupported protocol version",
        data: {
          requestedVersion: headerProtocolVersion.value,
          supportedVersions: [MCP_PROTOCOL_VERSION]
        }
      }
    };
  }

  const headerMethod = readStrictSingleHeader(req, "mcp-method");
  if (headerMethod.kind !== "ok") {
    return {
      jsonrpc: "2.0",
      id: reqId,
      error: {
        code: HEADER_MISMATCH_CODE,
        message:
          "HeaderMismatch: Mcp-Method header is required and must be a single non-empty value."
      }
    };
  }

  if (
    isPlainObject(body) &&
    typeof body.method === "string" &&
    headerMethod.value !== body.method
  ) {
    return {
      jsonrpc: "2.0",
      id: reqId,
      error: {
        code: HEADER_MISMATCH_CODE,
        message: "HeaderMismatch: Mcp-Method does not match body method."
      }
    };
  }

  const isToolsCall =
    headerMethod.value === "tools/call" ||
    (isPlainObject(body) && body.method === "tools/call");

  const headerName = readStrictSingleHeader(req, "mcp-name");
  if (isToolsCall) {
    if (headerName.kind !== "ok") {
      return {
        jsonrpc: "2.0",
        id: reqId,
        error: {
          code: HEADER_MISMATCH_CODE,
          message:
            "HeaderMismatch: Mcp-Name header is required for tools/call and must be a single non-empty value."
        }
      };
    }

    if (
      isPlainObject(body) &&
      isPlainObject(body.params) &&
      typeof body.params.name === "string" &&
      headerName.value !== body.params.name
    ) {
      return {
        jsonrpc: "2.0",
        id: reqId,
        error: {
          code: HEADER_MISMATCH_CODE,
          message: "HeaderMismatch: Mcp-Name does not match body tool name."
        }
      };
    }
  } else if (headerName.kind === "invalid") {
    return {
      jsonrpc: "2.0",
      id: reqId,
      error: {
        code: HEADER_MISMATCH_CODE,
        message: "HeaderMismatch: Invalid Mcp-Name header."
      }
    };
  }

  return null;
}

/**
 * Stateless Streamable HTTP handler for MCP 2026-07-28 (`POST /mcp`).
 * Ignores `Mcp-Session-Id` and `Last-Event-ID`, rejects non-POST with 405,
 * enforces Content-Type, body size, optional Origin allowlist, and the
 * 65536-byte UTF-8 response ceiling on all non-catalog responses.
 */
export function createMcpHttpRequestListener(
  options: StreamableHttpMcpOptions
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const endpointPath = options.path ?? DEFAULT_MCP_PATH;
  const maxBodyBytes =
    options.maxRequestBodyBytes ?? DEFAULT_MAX_REQUEST_BODY_BYTES;
  const maxResponseBytes =
    options.maxResponseBytes ?? MAX_TOOL_RESPONSE_UTF8_BYTES;
  const allowedOrigins = new Set(options.allowedOrigins ?? []);

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    let pathname: string;
    try {
      pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    } catch {
      writeBoundedJsonRpc(
        res,
        400,
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid Request URL" }
        },
        maxResponseBytes
      );
      return;
    }

    if (pathname !== endpointPath) {
      writeBoundedJsonRpc(
        res,
        404,
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32601, message: "Not Found" }
        },
        maxResponseBytes
      );
      return;
    }

    if (req.method !== "POST") {
      writeBoundedJsonRpc(
        res,
        405,
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Method Not Allowed: use POST" }
        },
        maxResponseBytes,
        { allow: "POST" }
      );
      return;
    }

    // Secure-by-default Origin policy (DNS rebinding protection):
    // requests without an Origin header (CLI/server clients) are allowed,
    // while any request carrying an Origin header must match an explicitly
    // configured allowed origin.
    const originHeader = req.headers.origin;
    if (originHeader !== undefined) {
      const origin = Array.isArray(originHeader)
        ? ""
        : originHeader.trim();
      if (origin.length === 0 || !allowedOrigins.has(origin)) {
        writeBoundedJsonRpc(
          res,
          403,
          {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32600, message: "Forbidden Origin" }
          },
          maxResponseBytes
        );
        return;
      }
    }

    const contentType = getSingleHeader(req, "content-type");
    if (!isJsonContentType(contentType)) {
      writeBoundedJsonRpc(
        res,
        415,
        {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32600,
            message: "Unsupported Media Type: expected application/json"
          }
        },
        maxResponseBytes
      );
      return;
    }

    const bodyRead = await readBoundedBody(req, maxBodyBytes);
    if (bodyRead.kind === "TOO_LARGE") {
      writeBoundedJsonRpc(
        res,
        413,
        {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32600,
            message: `Payload Too Large: request exceeds ${maxBodyBytes} UTF-8 bytes`
          }
        },
        maxResponseBytes
      );
      return;
    }
    if (bodyRead.kind === "ABORTED") {
      writeBoundedJsonRpc(
        res,
        400,
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid Request" }
        },
        maxResponseBytes
      );
      return;
    }

    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(bodyRead.text);
    } catch {
      writeBoundedJsonRpc(
        res,
        400,
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" }
        },
        maxResponseBytes
      );
      return;
    }

    const headerError = validateMcpHeadersAgainstBody(req, parsedBody);
    if (headerError !== null) {
      writeBoundedJsonRpc(res, 400, headerError, maxResponseBytes);
      return;
    }

    const response = await options.server.handleMessage(parsedBody);
    if (response === null) {
      res.writeHead(202, { "cache-control": "no-store" });
      res.end();
      return;
    }

    const isCatalogResponse =
      isPlainObject(parsedBody) &&
      parsedBody.method === "tools/list" &&
      "result" in response;

    if (isCatalogResponse) {
      const body = JSON.stringify(response);
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "content-length": String(Buffer.byteLength(body, "utf8"))
      });
      res.end(body);
      return;
    }

    const httpStatus =
      "error" in response && response.error.code === -32601 ? 404 : 200;
    writeBoundedJsonRpc(res, httpStatus, response, maxResponseBytes);
  };
}

export interface RunningMcpHttpServer {
  readonly server: Server;
  readonly host: string;
  readonly port: number;
  readonly url: string;
  close(): Promise<void>;
}

export async function startMcpHttpServer(
  options: StreamableHttpMcpOptions & {
    readonly host?: string;
    readonly port?: number;
  }
): Promise<RunningMcpHttpServer> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 0;
  const path = options.path ?? DEFAULT_MCP_PATH;
  const listener = createMcpHttpRequestListener(options);

  const server = createServer((req, res) => {
    void listener(req, res).catch(() => {
      if (!res.headersSent) {
        writeBoundedJsonRpc(
          res,
          500,
          {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32603, message: "Internal error" }
          },
          options.maxResponseBytes ?? MAX_TOOL_RESPONSE_UTF8_BYTES
        );
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;
  return {
    server,
    host: addr.address,
    port: addr.port,
    url: `http://${addr.address}:${addr.port}${path}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      })
  };
}

function parseIntEnv(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string
): number {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

export function loadMcpHttpConfigFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env
): McpHttpServerConfig {
  const indexerBaseUrl = env.TONALLI_MCP_INDEXER_BASE_URL?.trim();
  if (!indexerBaseUrl) {
    throw new Error("TONALLI_MCP_INDEXER_BASE_URL is required.");
  }

  const host = env.TONALLI_MCP_HOST?.trim() || "127.0.0.1";
  const port = parseIntEnv(env.TONALLI_MCP_PORT, 3100, 0, 65535, "TONALLI_MCP_PORT");
  const path = env.TONALLI_MCP_PATH?.trim() || DEFAULT_MCP_PATH;
  const indexerTimeoutMs = parseIntEnv(
    env.TONALLI_MCP_INDEXER_TIMEOUT_MS,
    5_000,
    100,
    60_000,
    "TONALLI_MCP_INDEXER_TIMEOUT_MS"
  );
  const maxRequestBodyBytes = parseIntEnv(
    env.TONALLI_MCP_MAX_BODY_BYTES,
    DEFAULT_MAX_REQUEST_BODY_BYTES,
    1_024,
    1_048_576,
    "TONALLI_MCP_MAX_BODY_BYTES"
  );
  const allowedOrigins = (env.TONALLI_MCP_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  return {
    indexerBaseUrl,
    host,
    port,
    path,
    indexerTimeoutMs,
    maxRequestBodyBytes,
    allowedOrigins
  };
}
