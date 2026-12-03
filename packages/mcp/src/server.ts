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
      return {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32700,
          message: "Parse error"
        }
      };
    }

    return this.handleMessage(parsed);
  }

  public async handleMessage(message: unknown): Promise<JsonRpcResponse | null> {
    if (
      typeof message !== "object" ||
      message === null ||
      Array.isArray(message)
    ) {
      return {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32600,
          message: "Invalid Request"
        }
      };
    }

    const req = message as Partial<JsonRpcRequest>;
    if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
      return {
        jsonrpc: "2.0",
        id: isValidRequestId(req.id) ? req.id : null,
        error: {
          code: -32600,
          message: "Invalid Request"
        }
      };
    }

    // Notifications (no id) are ignored without emitting a response.
    if (!("id" in req) || req.id === undefined) {
      return null;
    }

    if (!isValidRequestId(req.id)) {
      return {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32600,
          message: "Invalid Request"
        }
      };
    }

    const id = req.id;

    switch (req.method) {
      case "server/discover":
        return this.handleServerDiscover(id);
      case "tools/list":
        return this.handleToolsList(id);
      case "tools/call":
        return this.handleToolsCall(id, req.params);
      default:
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32601,
            message: `Method not found: ${req.method}`
          }
        };
    }
  }

  private handleServerDiscover(id: string | number | null): JsonRpcResponse {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        supportedProtocolVersions: [MCP_PROTOCOL_VERSION],
        contractVersion: CONTRACT_VERSION,
        serverInfo: {
          name: this.serverName,
          version: this.serverVersion
        },
        capabilities: {
          tools: {
            listChanged: false
          }
        },
        toolOrder: [...TOOL_ORDER]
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
      return {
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
      };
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
    if (typeof params !== "object" || params === null || Array.isArray(params)) {
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32602,
          message: "Invalid params: expected object with name and arguments."
        }
      };
    }

    const record = params as Record<string, unknown>;
    const toolName = record.name;
    if (!isToolName(toolName)) {
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32602,
          message: "Unknown or unsupported tool name."
        }
      };
    }

    const toolArgs = record.arguments;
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
    const budgetCheck = guardToolResponseBudget(
      envelope,
      this.maxToolResponseBytes
    );
    if (!budgetCheck.ok) {
      const limitErrorOutput = buildErrorOutput(
        toolName,
        "RESPONSE_LIMIT_EXCEEDED"
      );
      return this.buildToolCallEnvelope(id, limitErrorOutput);
    }

    return envelope;
  }
}
