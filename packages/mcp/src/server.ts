import {
  CONTRACT_VERSION,
  MAX_CATALOG_UTF8_BYTES,
  MAX_TOOL_RESPONSE_UTF8_BYTES,
  MCP_PROTOCOL_VERSION,
  TOOL_ORDER
} from "./constants.js";
import {
  buildErrorOutput,
  ReadOnlyMemoService
} from "./domain.js";
import {
  guardCatalog,
  guardToolResponseBudget
} from "./guards.js";
import {
  getSharedSchemaValidator,
  type ContractSchemaValidator
} from "./schema.js";
import type {
  AnyToolOutput,
  JsonRpcRequest,
  JsonRpcResponse,
  ReadOnlyMemoSource,
  ToolName
} from "./types.js";

export interface ReadOnlyMcpServerOptions {
  readonly source: ReadOnlyMemoSource;
  readonly validator?: ContractSchemaValidator;
  readonly serverName?: string;
  readonly serverVersion?: string;
  readonly catalogTtlMs?: number;
  readonly maxToolResponseBytes?: number;
  readonly maxCatalogBytes?: number;
  readonly checkRateLimit?: (tool: ToolName) => boolean;
}

const PROTOCOL_VERSION_META_KEY = "io.modelcontextprotocol/protocolVersion";
const SERVER_INFO_META_KEY = "io.modelcontextprotocol/serverInfo";
const UNSUPPORTED_PROTOCOL_VERSION_CODE = -32022;

function isToolName(value: unknown): value is ToolName {
  return (
    value === "list_memos" ||
    value === "get_memo_by_txid" ||
    value === "verify_memo_identity"
  );
}

function isValidRequestId(value: unknown): value is string | number | null {
  return (
    value === null ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class ReadOnlyMcpServer {
  private readonly service: ReadOnlyMemoService;
  private readonly validator: ContractSchemaValidator;
  private readonly serverName: string;
  private readonly serverVersion: string;
  private readonly catalogTtlMs: number;
  private readonly maxToolResponseBytes: number;
  private readonly maxCatalogBytes: number;

  constructor(options: ReadOnlyMcpServerOptions) {
    this.validator = options.validator ?? getSharedSchemaValidator();
    this.service = new ReadOnlyMemoService({
      source: options.source,
      validator: this.validator,
      ...(options.checkRateLimit !== undefined
        ? { checkRateLimit: options.checkRateLimit }
        : {})
    });
    this.serverName = options.serverName ?? "@tonalli-memo/mcp";
    this.serverVersion = options.serverVersion ?? "0.0.0";
    this.catalogTtlMs = options.catalogTtlMs ?? 1;
    this.maxToolResponseBytes =
      options.maxToolResponseBytes ?? MAX_TOOL_RESPONSE_UTF8_BYTES;
    this.maxCatalogBytes = options.maxCatalogBytes ?? MAX_CATALOG_UTF8_BYTES;
  }

  public async handleRawJsonLine(line: string): Promise<JsonRpcResponse | null> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return this.enforceBoundedResponse({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32700,
          message: "Parse error"
        }
      });
    }

    return this.handleMessage(parsed);
  }

  public async handleMessage(message: unknown): Promise<JsonRpcResponse | null> {
    if (!isPlainObject(message)) {
      return this.enforceBoundedResponse({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32600,
          message: "Invalid Request"
        }
      });
    }

    const req = message as Partial<JsonRpcRequest>;
    if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
      return this.enforceBoundedResponse({
        jsonrpc: "2.0",
        id: isValidRequestId(req.id) ? req.id : null,
        error: {
          code: -32600,
          message: "Invalid Request"
        }
      });
    }

    // Notifications (no id) are ignored without emitting a response.
    if (!("id" in req) || req.id === undefined) {
      return null;
    }

    if (!isValidRequestId(req.id)) {
      return this.enforceBoundedResponse({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32600,
          message: "Invalid Request"
        }
      });
    }

    const id = req.id;

    // Validate MCP protocol version declared in params._meta before dispatch.
    const versionError = this.validateProtocolVersion(id, req.params);
    if (versionError !== null) {
      return this.enforceBoundedResponse(versionError);
    }

    switch (req.method) {
      case "server/discover":
        return this.enforceBoundedResponse(this.handleServerDiscover(id));
      case "tools/list":
        return this.handleToolsList(id);
      case "tools/call":
        return this.handleToolsCall(id, req.params);
      default:
        return this.enforceBoundedResponse({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32601,
            message: `Method not found: ${req.method}`
          }
        });
    }
  }

  private validateProtocolVersion(
    id: string | number | null,
    params: unknown
  ): JsonRpcResponse | null {
    if (!isPlainObject(params)) {
      return null;
    }
    const meta = params._meta;
    if (!isPlainObject(meta)) {
      return null;
    }
    if (!(PROTOCOL_VERSION_META_KEY in meta)) {
      return null;
    }

    const requestedVersion = meta[PROTOCOL_VERSION_META_KEY];
    if (requestedVersion === MCP_PROTOCOL_VERSION) {
      return null;
    }

    let safeRequestedVersion: string | number | boolean | null;
    if (typeof requestedVersion === "string") {
      safeRequestedVersion = requestedVersion;
    } else if (typeof requestedVersion === "number") {
      safeRequestedVersion = Number.isFinite(requestedVersion)
        ? requestedVersion
        : null;
    } else if (typeof requestedVersion === "boolean" || requestedVersion === null) {
      safeRequestedVersion = requestedVersion;
    } else if (Array.isArray(requestedVersion)) {
      safeRequestedVersion = "[array]";
    } else {
      safeRequestedVersion = "[non-scalar]";
    }

    return {
      jsonrpc: "2.0",
      id,
      error: {
        code: UNSUPPORTED_PROTOCOL_VERSION_CODE,
        message: "Unsupported protocol version",
        data: {
          requestedVersion: safeRequestedVersion,
          supportedVersions: [MCP_PROTOCOL_VERSION]
        }
      }
    };
  }

  private enforceBoundedResponse(response: JsonRpcResponse): JsonRpcResponse {
    if (guardToolResponseBudget(response, this.maxToolResponseBytes).ok) {
      return response;
    }

    if ("error" in response) {
      // Retry with id: null while preserving code/message/data if bounded.
      const nullIdWithData: JsonRpcResponse = {
        jsonrpc: "2.0",
        id: null,
        error: response.error
      };
      if (guardToolResponseBudget(nullIdWithData, this.maxToolResponseBytes).ok) {
        return nullIdWithData;
      }

      // Drop potentially oversized error data and keep concise error with id: null.
      const nullIdMinimal: JsonRpcResponse = {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: response.error.code,
          message: response.error.message
        }
      };
      if (guardToolResponseBudget(nullIdMinimal, this.maxToolResponseBytes).ok) {
        return nullIdMinimal;
      }
    }

    return {
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32603,
        message: "RESPONSE_LIMIT_EXCEEDED"
      }
    };
  }

  private handleServerDiscover(id: string | number | null): JsonRpcResponse {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        resultType: "complete",
        supportedVersions: [MCP_PROTOCOL_VERSION],
        capabilities: {
          tools: {
            listChanged: false
          }
        },
        _meta: {
          [SERVER_INFO_META_KEY]: {
            name: this.serverName,
            version: this.serverVersion
          },
          "tonalli-memo/contractVersion": CONTRACT_VERSION,
          "tonalli-memo/toolOrder": [...TOOL_ORDER]
        }
      }
    };
  }

  private handleToolsList(id: string | number | null): JsonRpcResponse {
    const response: JsonRpcResponse = {
      jsonrpc: "2.0",
      id,
      result: {
        resultType: "complete",
        ttlMs: this.catalogTtlMs,
        cacheScope: "public",
        nextCursor: null,
        tools: this.validator.getCatalogTools()
      }
    };

    const guard = guardCatalog(response, this.maxCatalogBytes);
    if (!guard.ok) {
      return this.enforceBoundedResponse({
        jsonrpc: "2.0",
        id,
        error: {
          code: -32603,
          message: guard.error.message,
          data: {
            code: guard.error.code,
            bytes: guard.error.bytes,
            limit: guard.error.limit
          }
        }
      });
    }

    return response;
  }

  private buildToolCallEnvelope(
    id: string | number | null,
    output: AnyToolOutput
  ): JsonRpcResponse {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        resultType: "complete",
        isError: output.outcome !== "success",
        structuredContent: output,
        content: [
          {
            type: "text",
            text: JSON.stringify(output)
          }
        ]
      }
    };
  }

  private async handleToolsCall(
    id: string | number | null,
    params: unknown
  ): Promise<JsonRpcResponse> {
    if (!isPlainObject(params)) {
      return this.enforceBoundedResponse({
        jsonrpc: "2.0",
        id,
        error: {
          code: -32602,
          message: "Invalid params: expected object with name and arguments."
        }
      });
    }

    const toolName = params.name;
    if (!isToolName(toolName)) {
      return this.enforceBoundedResponse({
        jsonrpc: "2.0",
        id,
        error: {
          code: -32602,
          message: "Unknown or unsupported tool name."
        }
      });
    }

    const toolArgs = params.arguments;
    let output: AnyToolOutput;
    switch (toolName) {
      case "list_memos":
        output = await this.service.listMemos(toolArgs);
        break;
      case "get_memo_by_txid":
        output = await this.service.getMemoByTxid(toolArgs);
        break;
      case "verify_memo_identity":
        output = await this.service.verifyMemoIdentity(toolArgs);
        break;
    }

    const envelope = this.buildToolCallEnvelope(id, output);
    if (guardToolResponseBudget(envelope, this.maxToolResponseBytes).ok) {
      return envelope;
    }

    const limitErrorOutput = buildErrorOutput(
      toolName,
      "RESPONSE_LIMIT_EXCEEDED"
    );
    const limitEnvelope = this.buildToolCallEnvelope(id, limitErrorOutput);
    if (guardToolResponseBudget(limitEnvelope, this.maxToolResponseBytes).ok) {
      return limitEnvelope;
    }

    // If reflecting the request id causes even the RESPONSE_LIMIT_EXCEEDED
    // envelope to exceed the budget, normalize id to null so no emitted
    // JSON-RPC message ever exceeds maxToolResponseBytes.
    const boundedNullIdEnvelope = this.buildToolCallEnvelope(
      null,
      limitErrorOutput
    );
    return this.enforceBoundedResponse(boundedNullIdEnvelope);
  }
}
