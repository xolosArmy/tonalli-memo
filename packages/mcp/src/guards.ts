import {
  ADDRESS_PATTERN,
  ALIAS_PATTERN,
  CURSOR_PATTERN,
  FORBIDDEN_DERIVED_SOCIAL_FIELDS,
  FORBIDDEN_SECRET_KEYS,
  MAX_CATALOG_UTF8_BYTES,
  MAX_TOOL_RESPONSE_UTF8_BYTES,
  PROFILE_CODE_PATTERN,
  TXID_PATTERN
} from "./constants.js";
import type { ContractSchemaValidator } from "./schema.js";
import type {
  AnyToolOutput,
  CatalogBudgetError,
  ErrorCode,
  GetMemoByTxidInput,
  ListMemosInput,
  ToolName,
  VerifyMemoIdentityInput
} from "./types.js";

export function utf8ByteLength(value: unknown): number {
  const serialized = typeof value === "string" ? value : JSON.stringify(value);
  return Buffer.byteLength(serialized, "utf8");
}

export interface BudgetCheckResult {
  readonly ok: boolean;
  readonly bytes: number;
  readonly limit: number;
}

export function guardToolResponseBudget(
  jsonRpcMessage: unknown,
  maxBytes: number = MAX_TOOL_RESPONSE_UTF8_BYTES
): BudgetCheckResult {
  const bytes = utf8ByteLength(jsonRpcMessage);
  return {
    ok: bytes <= maxBytes,
    bytes,
    limit: maxBytes
  };
}

export type CatalogGuardResult =
  | {
      readonly ok: true;
      readonly bytes: number;
      readonly limit: number;
    }
  | {
      readonly ok: false;
      readonly error: CatalogBudgetError;
    };

export function guardCatalog(
  catalogMessage: unknown,
  maxBytes: number = MAX_CATALOG_UTF8_BYTES
): CatalogGuardResult {
  const bytes = utf8ByteLength(catalogMessage);
  if (bytes > maxBytes) {
    return {
      ok: false,
      error: {
        code: "CATALOG_EXCEEDS_UTF8_LIMIT",
        message: `Serialized tool catalog (${bytes} UTF-8 bytes) exceeds the ${maxBytes}-byte limit.`,
        bytes,
        limit: maxBytes
      }
    };
  }
  return {
    ok: true,
    bytes,
    limit: maxBytes
  };
}

export function findForbiddenDerivedSocialFields(value: unknown, path = "$"): string[] {
  const found: string[] = [];
  if (value === null || typeof value !== "object") {
    return found;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      found.push(...findForbiddenDerivedSocialFields(item, `${path}[${index}]`));
    });
    return found;
  }
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    const nextPath = `${path}.${key}`;
    if (FORBIDDEN_DERIVED_SOCIAL_FIELDS.has(key)) {
      found.push(nextPath);
    }
    found.push(...findForbiddenDerivedSocialFields(nested, nextPath));
  }
  return found;
}

export function findForbiddenSecretKeys(value: unknown, path = "$"): string[] {
  const found: string[] = [];
  if (value === null || typeof value !== "object") {
    return found;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      found.push(...findForbiddenSecretKeys(item, `${path}[${index}]`));
    });
    return found;
  }
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    const nextPath = `${path}.${key}`;
    if (FORBIDDEN_SECRET_KEYS.has(key)) {
      found.push(nextPath);
    }
    found.push(...findForbiddenSecretKeys(nested, nextPath));
  }
  return found;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type InputValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: ErrorCode };

/**
 * Validates input against TM-MCP-TOOLS.schema.json with the normative error
 * precedence defined in TM-MCP-ARCHITECTURE.md section 6:
 * 1. Non-object, unknown property, wrong type, missing required field -> INVALID_INPUT
 * 2. Only txid pattern fails -> INVALID_TXID
 * 3. Only cursor pattern fails -> INVALID_CURSOR
 * 4. Only expectedAlias pattern fails -> INVALID_ALIAS
 * 5. Only expectedAddress pattern fails -> INVALID_ADDRESS
 * 6. Any other malformed input -> INVALID_INPUT
 */
export function validateListMemosInput(
  rawInput: unknown,
  validator: ContractSchemaValidator
): InputValidationResult<ListMemosInput> {
  if (!isPlainObject(rawInput)) {
    return { ok: false, code: "INVALID_INPUT" };
  }

  const allowedKeys = new Set(["limit", "cursor", "protocol"]);
  for (const key of Object.keys(rawInput)) {
    if (!allowedKeys.has(key)) {
      return { ok: false, code: "INVALID_INPUT" };
    }
  }

  const { limit, cursor, protocol } = rawInput;
  if (
    typeof limit !== "number" ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50
  ) {
    return { ok: false, code: "INVALID_INPUT" };
  }

  if (protocol !== undefined && protocol !== "TM0" && protocol !== "TM1") {
    return { ok: false, code: "INVALID_INPUT" };
  }

  if (cursor !== undefined) {
    if (typeof cursor !== "string") {
      return { ok: false, code: "INVALID_INPUT" };
    }
    if (!CURSOR_PATTERN.test(cursor)) {
      return { ok: false, code: "INVALID_CURSOR" };
    }
  }

  const schemaCheck = validator.validateInput("list_memos", rawInput);
  if (!schemaCheck.valid) {
    return { ok: false, code: "INVALID_INPUT" };
  }

  return { ok: true, value: rawInput as unknown as ListMemosInput };
}

export function validateGetMemoByTxidInput(
  rawInput: unknown,
  validator: ContractSchemaValidator
): InputValidationResult<GetMemoByTxidInput> {
  if (!isPlainObject(rawInput)) {
    return { ok: false, code: "INVALID_INPUT" };
  }

  const keys = Object.keys(rawInput);
  if (keys.length !== 1 || keys[0] !== "txid") {
    return { ok: false, code: "INVALID_INPUT" };
  }

  const { txid } = rawInput;
  if (typeof txid !== "string") {
    return { ok: false, code: "INVALID_INPUT" };
  }

  if (!TXID_PATTERN.test(txid)) {
    return { ok: false, code: "INVALID_TXID" };
  }

  const schemaCheck = validator.validateInput("get_memo_by_txid", rawInput);
  if (!schemaCheck.valid) {
    return { ok: false, code: "INVALID_INPUT" };
  }

  return { ok: true, value: { txid } };
}

export function validateVerifyMemoIdentityInput(
  rawInput: unknown,
  validator: ContractSchemaValidator
): InputValidationResult<VerifyMemoIdentityInput> {
  if (!isPlainObject(rawInput)) {
    return { ok: false, code: "INVALID_INPUT" };
  }

  const allowedKeys = new Set([
    "txid",
    "expectedAlias",
    "expectedAddress",
    "expectedProfileCode"
  ]);
  for (const key of Object.keys(rawInput)) {
    if (!allowedKeys.has(key)) {
      return { ok: false, code: "INVALID_INPUT" };
    }
  }

  const { txid, expectedAlias, expectedAddress, expectedProfileCode } = rawInput;

  if (typeof txid !== "string") {
    return { ok: false, code: "INVALID_INPUT" };
  }

  if (
    expectedAlias === undefined &&
    expectedAddress === undefined &&
    expectedProfileCode === undefined
  ) {
    return { ok: false, code: "INVALID_INPUT" };
  }

  if (expectedAlias !== undefined && typeof expectedAlias !== "string") {
    return { ok: false, code: "INVALID_INPUT" };
  }
  if (expectedAddress !== undefined && typeof expectedAddress !== "string") {
    return { ok: false, code: "INVALID_INPUT" };
  }
  if (expectedProfileCode !== undefined) {
    if (
      typeof expectedProfileCode !== "string" ||
      !PROFILE_CODE_PATTERN.test(expectedProfileCode)
    ) {
      return { ok: false, code: "INVALID_INPUT" };
    }
  }

  const txidInvalid = !TXID_PATTERN.test(txid);
  const aliasInvalid =
    expectedAlias !== undefined && !ALIAS_PATTERN.test(expectedAlias);
  const addressInvalid =
    expectedAddress !== undefined && !ADDRESS_PATTERN.test(expectedAddress);

  const patternFailureCount =
    Number(txidInvalid) + Number(aliasInvalid) + Number(addressInvalid);

  if (patternFailureCount > 1) {
    return { ok: false, code: "INVALID_INPUT" };
  }
  if (txidInvalid) {
    return { ok: false, code: "INVALID_TXID" };
  }
  if (aliasInvalid) {
    return { ok: false, code: "INVALID_ALIAS" };
  }
  if (addressInvalid) {
    return { ok: false, code: "INVALID_ADDRESS" };
  }

  const schemaCheck = validator.validateInput("verify_memo_identity", rawInput);
  if (!schemaCheck.valid) {
    return { ok: false, code: "INVALID_INPUT" };
  }

  return { ok: true, value: rawInput as unknown as VerifyMemoIdentityInput };
}

export interface InvariantCheckResult {
  readonly ok: boolean;
  readonly violations: readonly string[];
}

export function enforceOutputInvariants(
  tool: ToolName,
  output: AnyToolOutput,
  validator: ContractSchemaValidator,
  context?: {
    readonly requestedLimit?: number;
    readonly requestedProtocol?: "TM0" | "TM1";
    readonly requestedTxid?: string;
  }
): InvariantCheckResult {
  const violations: string[] = [];

  const forbiddenSocial = findForbiddenDerivedSocialFields(output);
  if (forbiddenSocial.length > 0) {
    violations.push(`Forbidden derived social fields: ${forbiddenSocial.join(", ")}`);
  }

  const forbiddenSecrets = findForbiddenSecretKeys(output);
  if (forbiddenSecrets.length > 0) {
    violations.push(`Forbidden secret keys: ${forbiddenSecrets.join(", ")}`);
  }

  const schemaResult = validator.validateOutput(tool, output);
  if (!schemaResult.valid) {
    violations.push(`Schema validation failed: ${schemaResult.errors.join("; ")}`);
  }

  if (output.tool === "list_memos" && output.outcome === "success") {
    // I-01: itemCount === items.length
    if (output.itemCount !== output.items.length) {
      violations.push("I-01 violated: itemCount does not equal items.length");
    }
    // I-05: output.limit === requestedLimit
    if (
      context?.requestedLimit !== undefined &&
      output.limit !== context.requestedLimit
    ) {
      violations.push("I-05 violated: output limit differs from requested limit");
    }
    // I-06: requestedProtocol enforced on every item
    if (context?.requestedProtocol !== undefined) {
      for (const item of output.items) {
        if (item.protocol !== context.requestedProtocol) {
          violations.push("I-06 violated: item protocol does not match requested filter");
          break;
        }
      }
    }
    // I-13: EXHAUSTED requires itemCount === items.length && itemCount < limit
    if (output.page.status === "EXHAUSTED" && output.itemCount >= output.limit) {
      violations.push("I-13 violated: EXHAUSTED page cannot have itemCount >= limit");
    }
  }

  if (output.tool === "get_memo_by_txid" && output.outcome === "success") {
    // I-02: txid matches requested txid and transaction.txid
    if (
      context?.requestedTxid !== undefined &&
      (output.txid !== context.requestedTxid ||
        output.transaction.txid !== context.requestedTxid)
    ) {
      violations.push("I-02 violated: response txid mismatch");
    }
  }

  if (output.tool === "verify_memo_identity" && output.outcome === "success") {
    // I-02: txid matches requested txid
    if (
      context?.requestedTxid !== undefined &&
      output.txid !== context.requestedTxid
    ) {
      violations.push("I-02 violated: response txid mismatch");
    }
  }

  return {
    ok: violations.length === 0,
    violations
  };
}
