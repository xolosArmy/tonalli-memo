import {
  ADDRESS_PATTERN,
  PROFILE_CODE_PATTERN,
  TXID_PATTERN
} from "./constants.js";
import { EMPTY_REFERENCE_REGISTRY } from "./fixtures.js";
import {
  findForbiddenDerivedSocialFields,
  findForbiddenSecretKeys
} from "./guards.js";
import type {
  Candidate,
  ChainStatus,
  MemoListItem,
  MemoTransactionSummary,
  MemoVerificationRecord,
  NftAttachment,
  ProfileCode,
  ProtocolName,
  ReadOnlyMemoSource,
  RegistrySnapshot,
  SourceGetByTxidResult,
  SourceListResult,
  Tm1Authorship,
  VerificationStatus
} from "./types.js";

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_INDEXER_RESPONSE_BYTES = 1_048_576; // 1 MiB
const INDEXER_FEED_MAX_LIMIT = 100;
const PKH_PATTERN = /^[0-9a-f]{40}$/;

const VALID_VERIFICATION_STATUSES: ReadonlySet<string> = new Set([
  "VERIFIED",
  "UNAUTHORIZED",
  "NO_MEMO",
  "INVALID_MEMO",
  "MULTIPLE_MEMOS"
]);

export interface IndexerHttpReadOnlyMemoSourceOptions {
  readonly baseUrl: string;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly registry?: RegistrySnapshot;
  readonly fetchImpl?: typeof fetch;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isNullableNonNegativeInt(value: unknown): value is number | null {
  return value === null || isNonNegativeInt(value);
}

function isChainStatus(value: unknown): value is ChainStatus {
  return value === "confirmed" || value === "unconfirmed";
}

function isProfileCode(value: unknown): value is ProfileCode {
  return typeof value === "string" && PROFILE_CODE_PATTERN.test(value);
}

function normalizeBaseUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid indexer base URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Indexer base URL must use http or https protocol.");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("Indexer base URL must not contain embedded credentials.");
  }
  const normalized = parsed.toString();
  return normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
}

function parseCandidate(value: unknown): Candidate | undefined {
  if (value === null) {
    return null;
  }
  if (!isPlainObject(value)) {
    return undefined;
  }
  if (
    value.protocol === "TM0" &&
    isNonNegativeInt(value.outputIndex) &&
    isNonNegativeInt(value.pushIndex) &&
    Object.keys(value).length === 3
  ) {
    return {
      protocol: "TM0",
      outputIndex: value.outputIndex,
      pushIndex: value.pushIndex
    };
  }
  if (
    value.protocol === "TM1" &&
    isNonNegativeInt(value.outputIndex) &&
    Object.keys(value).length === 2
  ) {
    return {
      protocol: "TM1",
      outputIndex: value.outputIndex
    };
  }
  return undefined;
}

function parseTm1Authorship(value: unknown): Tm1Authorship | null | undefined {
  if (value === null) {
    return null;
  }
  if (!isPlainObject(value)) {
    return undefined;
  }
  if (
    typeof value.publicKeyHashHex === "string" &&
    PKH_PATTERN.test(value.publicKeyHashHex) &&
    (value.sighashByte === 65 || value.sighashByte === 193) &&
    value.trustModel === "trusted-chronik"
  ) {
    return {
      publicKeyHashHex: value.publicKeyHashHex,
      sighashByte: value.sighashByte,
      trustModel: "trusted-chronik"
    };
  }
  return undefined;
}

function parseAttachment(value: unknown): NftAttachment | null | undefined {
  if (value === null) {
    return null;
  }
  if (!isPlainObject(value)) {
    return undefined;
  }
  if (
    value.type === "NFT" &&
    typeof value.tokenId === "string" &&
    TXID_PATTERN.test(value.tokenId) &&
    (value.ownership === "VERIFIED_AT_INDEXING" ||
      value.ownership === "UNVERIFIED")
  ) {
    return {
      type: "NFT",
      tokenId: value.tokenId,
      ownership: value.ownership,
      ownershipMeaning: "INDEXER_OBSERVATION_AT_INDEXING_TIME",
      dereference: "FORBIDDEN"
    };
  }
  return undefined;
}

function parseTransactionSummary(
  raw: unknown
): MemoTransactionSummary | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  if (
    typeof raw.txid !== "string" ||
    !TXID_PATTERN.test(raw.txid) ||
    !isChainStatus(raw.chainStatus) ||
    typeof raw.isCoinbase !== "boolean" ||
    typeof raw.isFinal !== "boolean" ||
    !isNullableNonNegativeInt(raw.blockHeight) ||
    !(
      raw.blockHash === null ||
      (typeof raw.blockHash === "string" && TXID_PATTERN.test(raw.blockHash))
    ) ||
    !isNullableNonNegativeInt(raw.blockTimestamp) ||
    !isNullableNonNegativeInt(raw.firstSeenAt) ||
    !isNonNegativeInt(raw.firstIndexedAt) ||
    !isNonNegativeInt(raw.updatedAt)
  ) {
    return null;
  }

  return {
    txid: raw.txid,
    chainStatus: raw.chainStatus,
    isCoinbase: raw.isCoinbase,
    isFinal: raw.isFinal,
    blockHeight: raw.blockHeight,
    blockHash: raw.blockHash,
    blockTimestamp: raw.blockTimestamp,
    firstSeenAt: raw.firstSeenAt,
    firstIndexedAt: raw.firstIndexedAt,
    updatedAt: raw.updatedAt
  };
}

function parseVerificationRecord(
  raw: unknown,
  expectedTxid: string
): MemoVerificationRecord | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  if (
    typeof raw.txid !== "string" ||
    !TXID_PATTERN.test(raw.txid) ||
    raw.txid !== expectedTxid
  ) {
    return null;
  }
  if (
    typeof raw.status !== "string" ||
    !VALID_VERIFICATION_STATUSES.has(raw.status)
  ) {
    return null;
  }
  if (raw.protocol !== "TM0" && raw.protocol !== "TM1") {
    return null;
  }

  const protocolVersion = raw.protocolVersion;
  if (
    protocolVersion !== null &&
    protocolVersion !== 0 &&
    protocolVersion !== 1
  ) {
    return null;
  }

  const eventType = raw.eventType;
  if (
    eventType !== null &&
    eventType !== "p" &&
    eventType !== "s" &&
    eventType !== "POST"
  ) {
    return null;
  }

  const profileCode = raw.profileCode;
  if (profileCode !== null && !isProfileCode(profileCode)) {
    return null;
  }

  if (!isNullableNonNegativeInt(raw.byteLength)) {
    return null;
  }

  const candidate = parseCandidate(raw.candidate);
  if (candidate === undefined) {
    return null;
  }

  const authorizingAddress = raw.authorizingAddress;
  if (
    authorizingAddress !== null &&
    (typeof authorizingAddress !== "string" ||
      !ADDRESS_PATTERN.test(authorizingAddress))
  ) {
    return null;
  }

  if (!isNullableNonNegativeInt(raw.authorizingInputIndex)) {
    return null;
  }
  if (!isNullableNonNegativeInt(raw.evaluationHeight)) {
    return null;
  }

  const tm1Authorship = parseTm1Authorship(raw.tm1Authorship);
  if (tm1Authorship === undefined) {
    return null;
  }

  const attachment = parseAttachment(raw.attachment);
  if (attachment === undefined) {
    return null;
  }

  if (raw.payload !== null && typeof raw.payload !== "string") {
    return null;
  }
  if (raw.displayPayload !== null && typeof raw.displayPayload !== "string") {
    return null;
  }

  return {
    status: raw.status as VerificationStatus,
    protocol: raw.protocol,
    protocolVersion,
    eventType,
    profileCode,
    byteLength: raw.byteLength,
    candidate,
    authorizingAddress,
    authorizingInputIndex: raw.authorizingInputIndex,
    evaluationHeight: raw.evaluationHeight,
    tm1Authorship,
    attachment,
    untrustedPublicContent: {
      trust: "UNTRUSTED_CHAIN_DATA",
      instructionStatus: "NOT_INSTRUCTIONS",
      payload: raw.payload ?? "",
      displayPayload: raw.displayPayload
    }
  };
}

function mapFeedItemDto(raw: unknown): MemoListItem | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  const transaction = parseTransactionSummary(raw.transaction);
  if (transaction === null) {
    return null;
  }
  const verification = parseVerificationRecord(raw.verification, transaction.txid);
  if (verification === null || verification.status !== "VERIFIED") {
    return null;
  }

  const base = {
    txid: transaction.txid,
    chainStatus: transaction.chainStatus,
    blockHeight: transaction.blockHeight,
    blockHash: transaction.blockHash,
    indexerStatus: "VERIFIED" as const,
    profileCode: verification.profileCode,
    byteLength: verification.byteLength,
    candidate: verification.candidate,
    authorizingAddress: verification.authorizingAddress,
    authorizingInputIndex: verification.authorizingInputIndex,
    evaluationHeight: verification.evaluationHeight,
    tm1Authorship: verification.tm1Authorship,
    attachment: verification.attachment,
    untrustedPublicContent: verification.untrustedPublicContent
  };

  if (
    verification.protocol === "TM0" &&
    verification.protocolVersion === 0 &&
    (verification.eventType === "p" || verification.eventType === "s")
  ) {
    return {
      ...base,
      protocol: "TM0",
      protocolVersion: 0,
      eventType: verification.eventType
    };
  }

  if (
    verification.protocol === "TM1" &&
    verification.protocolVersion === 1 &&
    verification.eventType === "POST"
  ) {
    return {
      ...base,
      protocol: "TM1",
      protocolVersion: 1,
      eventType: "POST"
    };
  }

  return null;
}

type FetchJsonResult =
  | { readonly kind: "OK"; readonly status: number; readonly body: unknown }
  | { readonly kind: "MALFORMED"; readonly status: number }
  | { readonly kind: "UNAVAILABLE" };

/**
 * Strictly read-only HTTP adapter backed by the public read model of
 * `@tonalli-memo/indexer` (`GET /api/v1/ready`, `GET /api/v1/feed`,
 * `GET /api/v1/tx/:txid`). Never touches admin routes, write routes,
 * Chronik, SQLite, or secrets.
 */
export class IndexerHttpReadOnlyMemoSource implements ReadOnlyMemoSource {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly registry: RegistrySnapshot;
  private readonly fetchImpl: typeof fetch;

  constructor(options: IndexerHttpReadOnlyMemoSourceOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxResponseBytes =
      options.maxResponseBytes ?? DEFAULT_MAX_INDEXER_RESPONSE_BYTES;
    this.registry = options.registry ?? EMPTY_REFERENCE_REGISTRY;
    this.fetchImpl = options.fetchImpl ?? fetch;

    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs < 1) {
      throw new Error("timeoutMs must be a positive integer.");
    }
    if (!Number.isInteger(this.maxResponseBytes) || this.maxResponseBytes < 1) {
      throw new Error("maxResponseBytes must be a positive integer.");
    }
  }

  public getRegistrySnapshot(): RegistrySnapshot {
    return this.registry;
  }

  public async isReady(): Promise<boolean> {
    const res = await this.fetchJson("/api/v1/ready");
    if (res.kind !== "OK" || res.status !== 200) {
      return false;
    }
    if (!isPlainObject(res.body)) {
      return false;
    }
    return (
      res.body.status === "ready" &&
      res.body.service === "tonalli-memo-indexer"
    );
  }

  public async listMemos(params: {
    readonly limit: number;
    readonly cursor?: string;
    readonly protocol?: ProtocolName;
  }): Promise<SourceListResult> {
    // Public HTTP feed does not emit cursors; never ignore or invent one.
    if (params.cursor !== undefined) {
      return { status: "INVALID_CURSOR" };
    }

    const upstreamLimit =
      params.protocol !== undefined ? INDEXER_FEED_MAX_LIMIT : params.limit;
    const res = await this.fetchJson(`/api/v1/feed?limit=${upstreamLimit}`);

    if (res.kind === "UNAVAILABLE") {
      return { status: "UNAVAILABLE" };
    }
    if (res.kind === "MALFORMED") {
      // Non-JSON 404 (e.g. reverse-proxy/broken route HTML) must fail closed
      // as UNAVAILABLE rather than asserting index absence or INTERNAL_ERROR.
      if (res.status === 404) {
        return { status: "UNAVAILABLE" };
      }
      return { status: "MALFORMED" };
    }
    if (res.status >= 500 || res.status === 429) {
      return { status: "UNAVAILABLE" };
    }
    if (res.status !== 200 || !isPlainObject(res.body)) {
      return { status: "MALFORMED" };
    }

    if (
      findForbiddenDerivedSocialFields(res.body).length > 0 ||
      findForbiddenSecretKeys(res.body).length > 0
    ) {
      return { status: "MALFORMED" };
    }

    if (!Array.isArray(res.body.items)) {
      return { status: "MALFORMED" };
    }

    const mappedAll: MemoListItem[] = [];
    for (const rawItem of res.body.items) {
      const mapped = mapFeedItemDto(rawItem);
      if (mapped === null) {
        return { status: "MALFORMED" };
      }
      mappedAll.push(mapped);
    }

    if (params.protocol !== undefined) {
      const filtered = mappedAll.filter(
        (item) => item.protocol === params.protocol
      );
      const sliced = filtered.slice(0, params.limit);
      const upstreamExhausted = mappedAll.length < INDEXER_FEED_MAX_LIMIT;
      return {
        status: "OK",
        items: sliced,
        supportsContinuation: false,
        queryCompleted: upstreamExhausted && filtered.length < params.limit,
        nextCursor: null
      };
    }

    const sliced = mappedAll.slice(0, params.limit);
    return {
      status: "OK",
      items: sliced,
      supportsContinuation: false,
      queryCompleted: mappedAll.length < params.limit,
      nextCursor: null
    };
  }

  public async getMemoByTxid(txid: string): Promise<SourceGetByTxidResult> {
    if (!TXID_PATTERN.test(txid)) {
      return { status: "MALFORMED" };
    }

    const res = await this.fetchJson(`/api/v1/tx/${txid}`);
    if (res.kind === "UNAVAILABLE") {
      return { status: "UNAVAILABLE" };
    }
    if (res.kind === "MALFORMED") {
      // Non-JSON 404 (e.g. reverse-proxy/broken route HTML) must fail closed
      // as UNAVAILABLE rather than asserting index absence or INTERNAL_ERROR.
      if (res.status === 404) {
        return { status: "UNAVAILABLE" };
      }
      return { status: "MALFORMED" };
    }

    if (res.status === 404) {
      if (
        isPlainObject(res.body) &&
        isPlainObject(res.body.error) &&
        res.body.error.code === "TRANSACTION_NOT_FOUND"
      ) {
        return { status: "ABSENT" };
      }
      return { status: "UNAVAILABLE" };
    }

    if (res.status >= 500 || res.status === 429) {
      return { status: "UNAVAILABLE" };
    }
    if (res.status !== 200 || !isPlainObject(res.body)) {
      return { status: "MALFORMED" };
    }

    if (
      findForbiddenDerivedSocialFields(res.body).length > 0 ||
      findForbiddenSecretKeys(res.body).length > 0
    ) {
      return { status: "MALFORMED" };
    }

    const transaction = parseTransactionSummary(res.body.transaction);
    if (transaction === null) {
      return { status: "MALFORMED" };
    }

    let verification: MemoVerificationRecord | null;
    if (res.body.verification === null) {
      verification = null;
    } else {
      const parsed = parseVerificationRecord(
        res.body.verification,
        transaction.txid
      );
      if (parsed === null) {
        return { status: "MALFORMED" };
      }
      verification = parsed;
    }

    return {
      status: "PRESENT",
      record: {
        transaction,
        verification
      }
    };
  }

  private async fetchJson(path: string): Promise<FetchJsonResult> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: "GET",
        headers: {
          accept: "application/json"
        },
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs)
      });
    } catch {
      return { kind: "UNAVAILABLE" };
    }

    // Classify upstream transient/overload HTTP statuses before parsing JSON,
    // because reverse proxies and gateways frequently return HTML, plain text,
    // or empty bodies on 429/5xx responses.
    if (response.status >= 500 || response.status === 429) {
      try {
        await response.body?.cancel();
      } catch {
        // Ignore stream cancellation errors on already-failed responses.
      }
      return { kind: "UNAVAILABLE" };
    }

    let rawText: string;
    try {
      const reader = response.body?.getReader();
      if (!reader) {
        rawText = await response.text();
        if (Buffer.byteLength(rawText, "utf8") > this.maxResponseBytes) {
          return { kind: "MALFORMED", status: response.status };
        }
      } else {
        const chunks: Uint8Array[] = [];
        let totalBytes = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          totalBytes += value.byteLength;
          if (totalBytes > this.maxResponseBytes) {
            await reader.cancel();
            return { kind: "MALFORMED", status: response.status };
          }
          chunks.push(value);
        }
        rawText = Buffer.concat(chunks).toString("utf8");
      }
    } catch {
      return { kind: "UNAVAILABLE" };
    }

    try {
      const body: unknown = JSON.parse(rawText);
      return { kind: "OK", status: response.status, body };
    } catch {
      return { kind: "MALFORMED", status: response.status };
    }
  }
}
