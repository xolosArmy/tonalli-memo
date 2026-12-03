import { readFileSync } from "node:fs";
import Ajv2020Module from "ajv/dist/2020.js";
import type { ValidateFunction } from "ajv";
import { TOOL_ORDER } from "./constants.js";
import type { ToolName } from "./types.js";

export interface RawToolCatalogEntry {
  readonly name: ToolName;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: string;
  readonly outputSchema: string;
  readonly annotations: {
    readonly readOnlyHint: true;
    readonly destructiveHint: false;
    readonly openWorldHint: true;
  };
  readonly webmcpAnnotations?: {
    readonly readOnlyHint: true;
    readonly untrustedContentHint: true;
    readonly consequentialHint: false;
  };
}

export interface RawToolsSchemaDocument {
  readonly $schema: string;
  readonly $id: string;
  readonly title: string;
  readonly description: string;
  readonly "x-contractVersion": string;
  readonly "x-mcpProtocol": string;
  readonly "x-toolOrder": readonly ToolName[];
  readonly "x-toolCatalog": Readonly<Record<ToolName, RawToolCatalogEntry>>;
  readonly $defs: Readonly<Record<string, Record<string, unknown>>>;
}

export interface ResolvedToolDefinition {
  readonly name: ToolName;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly outputSchema: Record<string, unknown>;
  readonly annotations: {
    readonly readOnlyHint: true;
    readonly destructiveHint: false;
    readonly openWorldHint: true;
  };
}

export interface SchemaValidationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
}

const SCHEMA_FILE_URL = new URL("../../../docs/mcp/TM-MCP-TOOLS.schema.json", import.meta.url);

let cachedDocument: RawToolsSchemaDocument | null = null;

export function loadToolsSchemaDocument(): RawToolsSchemaDocument {
  if (cachedDocument !== null) {
    return cachedDocument;
  }
  const raw = readFileSync(SCHEMA_FILE_URL, "utf8");
  cachedDocument = JSON.parse(raw) as RawToolsSchemaDocument;
  return cachedDocument;
}

function collectInternalRefs(node: unknown, visited: Set<string>): void {
  if (node === null || typeof node !== "object") {
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      collectInternalRefs(item, visited);
    }
    return;
  }
  const record = node as Record<string, unknown>;
  for (const [key, value] of Object.entries(record)) {
    if (key === "$ref" && typeof value === "string") {
      const prefix = "#/$defs/";
      if (!value.startsWith(prefix)) {
        throw new Error(`External or unsupported $ref is forbidden: ${value}`);
      }
      const defName = value.slice(prefix.length);
      if (!visited.has(defName)) {
        visited.add(defName);
      }
    } else {
      collectInternalRefs(value, visited);
    }
  }
}

function buildSelfContainedSchema(
  rootRef: string,
  allDefs: Readonly<Record<string, Record<string, unknown>>>
): Record<string, unknown> {
  const prefix = "#/$defs/";
  if (!rootRef.startsWith(prefix)) {
    throw new Error(`Unsupported schema reference: ${rootRef}`);
  }
  const rootName = rootRef.slice(prefix.length);
  const rootSchema = allDefs[rootName];
  if (!rootSchema) {
    throw new Error(`Missing $defs entry: ${rootName}`);
  }

  const needed = new Set<string>();
  const queue: unknown[] = [rootSchema];
  while (queue.length > 0) {
    const current = queue.shift();
    const discovered = new Set<string>();
    collectInternalRefs(current, discovered);
    for (const defName of discovered) {
      if (!needed.has(defName)) {
        needed.add(defName);
        const defNode = allDefs[defName];
        if (!defNode) {
          throw new Error(`Unresolved internal $ref: #/$defs/${defName}`);
        }
        queue.push(defNode);
      }
    }
  }

  const bundledDefs: Record<string, unknown> = {};
  for (const defName of needed) {
    bundledDefs[defName] = allDefs[defName];
  }

  const result: Record<string, unknown> = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    ...rootSchema
  };

  if (needed.size > 0) {
    result.$defs = bundledDefs;
  }

  return result;
}

type Ajv2020Constructor = new (options?: Record<string, unknown>) => {
  addSchema(schema: Record<string, unknown>, key?: string): unknown;
  getSchema(keyRef: string): ValidateFunction | undefined;
};

function resolveAjv2020Constructor(): Ajv2020Constructor {
  const candidate = Ajv2020Module as unknown as
    | Ajv2020Constructor
    | { default?: Ajv2020Constructor };
  if (typeof candidate === "function") {
    return candidate;
  }
  if (candidate && typeof candidate.default === "function") {
    return candidate.default;
  }
  throw new Error("Unable to resolve Ajv2020 constructor.");
}

export class ContractSchemaValidator {
  private readonly document: RawToolsSchemaDocument;
  private readonly inputValidators: Record<ToolName, ValidateFunction>;
  private readonly outputValidators: Record<ToolName, ValidateFunction>;
  private readonly catalogTools: readonly ResolvedToolDefinition[];

  constructor(document: RawToolsSchemaDocument = loadToolsSchemaDocument()) {
    this.document = document;
    const Ajv2020 = resolveAjv2020Constructor();
    const ajv = new Ajv2020({
      strict: false,
      allErrors: true,
      coerceTypes: false,
      useDefaults: false,
      removeAdditional: false,
      validateFormats: false
    });

    ajv.addSchema(document as unknown as Record<string, unknown>, document.$id);

    const compileRef = (ref: string): ValidateFunction => {
      const fn = ajv.getSchema(`${document.$id}${ref}`);
      if (!fn) {
        throw new Error(`Failed to compile schema reference: ${ref}`);
      }
      return fn;
    };

    const catalog = document["x-toolCatalog"];
    this.inputValidators = {
      list_memos: compileRef(catalog.list_memos.inputSchema),
      get_memo_by_txid: compileRef(catalog.get_memo_by_txid.inputSchema),
      verify_memo_identity: compileRef(catalog.verify_memo_identity.inputSchema)
    };

    this.outputValidators = {
      list_memos: compileRef(catalog.list_memos.outputSchema),
      get_memo_by_txid: compileRef(catalog.get_memo_by_txid.outputSchema),
      verify_memo_identity: compileRef(catalog.verify_memo_identity.outputSchema)
    };

    this.catalogTools = TOOL_ORDER.map((toolName): ResolvedToolDefinition => {
      const entry = catalog[toolName];
      return {
        name: entry.name,
        title: entry.title,
        description: entry.description,
        inputSchema: buildSelfContainedSchema(entry.inputSchema, document.$defs),
        outputSchema: buildSelfContainedSchema(entry.outputSchema, document.$defs),
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          openWorldHint: true
        }
      };
    });
  }

  public getSchemaDocument(): RawToolsSchemaDocument {
    return this.document;
  }

  public getCatalogTools(): readonly ResolvedToolDefinition[] {
    return this.catalogTools;
  }

  public validateInput(tool: ToolName, input: unknown): SchemaValidationResult {
    const validator = this.inputValidators[tool];
    const valid = Boolean(validator(input));
    return {
      valid,
      errors: valid
        ? []
        : (validator.errors ?? []).map((err) => `${err.instancePath || "/"}: ${err.message ?? "invalid"}`)
    };
  }

  public validateOutput(tool: ToolName, output: unknown): SchemaValidationResult {
    const validator = this.outputValidators[tool];
    const valid = Boolean(validator(output));
    return {
      valid,
      errors: valid
        ? []
        : (validator.errors ?? []).map((err) => `${err.instancePath || "/"}: ${err.message ?? "invalid"}`)
    };
  }
}

let sharedValidator: ContractSchemaValidator | null = null;

export function getSharedSchemaValidator(): ContractSchemaValidator {
  if (sharedValidator === null) {
    sharedValidator = new ContractSchemaValidator();
  }
  return sharedValidator;
}
