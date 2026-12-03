import {
  AUTHORITY,
  CONTRACT_VERSION,
  CURSOR_PATTERN,
  ERROR_MESSAGES,
  EXCLUDED_PROOFS,
  LIMITS,
  NOT_ASSERTED,
  STATIC_ALIAS_TO_PROFILE,
  TXID_PATTERN
} from "./constants.js";
import {
  enforceOutputInvariants,
  validateGetMemoByTxidInput,
  validateListMemosInput,
  validateVerifyMemoIdentityInput
} from "./guards.js";
import {
  getSharedSchemaValidator,
  type ContractSchemaValidator
} from "./schema.js";
import type {
  ErrorCode,
  GetMemoByTxidOutput,
  ListMemosOutput,
  MatchProvenance,
  NoMatchReason,
  PageInfo,
  Provenance,
  ReadOnlyMemoSource,
  RegistryProvenance,
  RegistrySnapshot,
  ToolErrorOrUnavailableOutput,
  ToolName,
  UnavailableCode,
  VerifyMemoIdentityOutput
} from "./types.js";

export interface ReadOnlyMemoServiceOptions {
  readonly source: ReadOnlyMemoSource;
  readonly validator?: ContractSchemaValidator;
  readonly checkRateLimit?: (tool: ToolName) => boolean;
}

export function buildErrorOutput<
  TTool extends ToolName,
  TCode extends ErrorCode
>(
  tool: TTool,
  code: TCode
): ToolErrorOrUnavailableOutput<TTool, "error", TCode> {
  const isAbsent = code === "MEMO_NOT_FOUND";
  return {
    contractVersion: CONTRACT_VERSION,
    tool,
    outcome: "error",
    code,
    message: ERROR_MESSAGES[code],
    limits: LIMITS,
    authority: AUTHORITY,
    notAsserted: NOT_ASSERTED,
    indexPresence: isAbsent ? "ABSENT" : "NOT_ASSERTED",
    aliasExistence: "NOT_ASSERTED",
    observationClass: isAbsent ? "INDEX_ABSENT" : "NOT_ASSERTED"
  };
}

export function buildUnavailableOutput<
  TTool extends ToolName,
  TCode extends UnavailableCode
>(
  tool: TTool,
  code: TCode
): ToolErrorOrUnavailableOutput<TTool, "unavailable", TCode> {
  return {
    contractVersion: CONTRACT_VERSION,
    tool,
    outcome: "unavailable",
    code,
    message: ERROR_MESSAGES[code],
    limits: LIMITS,
    authority: AUTHORITY,
    notAsserted: NOT_ASSERTED,
    indexPresence: "NOT_ASSERTED",
    aliasExistence: "NOT_ASSERTED",
    observationClass:
      code === "INDEXER_UNAVAILABLE" ? "SOURCE_UNAVAILABLE" : "NOT_ASSERTED"
  };
}

function isAdmittedProtocolIdentity(record: {
  readonly protocol: unknown;
  readonly protocolVersion: unknown;
  readonly eventType: unknown;
}): boolean {
  if (record.protocol === "TM0") {
    return (
      record.protocolVersion === 0 &&
      (record.eventType === "p" || record.eventType === "s")
    );
  }
  if (record.protocol === "TM1") {
    return record.protocolVersion === 1 && record.eventType === "POST";
  }
  return false;
}

function isStoredIdentityValid(record: {
  readonly protocol: unknown;
  readonly protocolVersion: unknown;
  readonly eventType: unknown;
}): boolean {
  if (record.protocol === "TM0") {
    return (
      (record.protocolVersion === null || record.protocolVersion === 0) &&
      (record.eventType === null ||
        record.eventType === "p" ||
        record.eventType === "s")
    );
  }
  if (record.protocol === "TM1") {
    return (
      (record.protocolVersion === null || record.protocolVersion === 1) &&
      (record.eventType === null || record.eventType === "POST")
    );
  }
  return false;
}

function buildRegistryProvenance(snapshot: RegistrySnapshot): RegistryProvenance {
  if (snapshot.authorizedAddressSet === "OTHER_DOCUMENTED") {
    if (!snapshot.documentedRegistry) {
      throw new Error("OTHER_DOCUMENTED requires documentedRegistry metadata.");
    }
    return {
      schemaVersion: 1,
      network: "ecash-mainnet",
      dynamicAliasResolution: "NOT_AVAILABLE",
      authorizedAddressSet: "OTHER_DOCUMENTED",
      documentedRegistry: snapshot.documentedRegistry
    };
  }
  return {
    schemaVersion: 1,
    network: "ecash-mainnet",
    dynamicAliasResolution: "NOT_AVAILABLE",
    authorizedAddressSet: snapshot.authorizedAddressSet
  };
}

function buildProvenance(snapshot: RegistrySnapshot): Provenance {
  return {
    source: "tonalli-memo-1.0-indexer-public-read-model",
    sourceAvailability: "AVAILABLE",
    readiness: "READY",
    registry: buildRegistryProvenance(snapshot),
    cryptographyPerformedByMcp: false
  };
}

function buildMatchProvenance(snapshot: RegistrySnapshot): MatchProvenance {
  if (snapshot.authorizedAddressSet === "EMPTY_AT_REFERENCE_SHA") {
    throw new Error("MATCH is forbidden with EMPTY_AT_REFERENCE_SHA.");
  }
  if (snapshot.authorizedAddressSet === "OTHER_DOCUMENTED") {
    if (!snapshot.documentedRegistry) {
      throw new Error("OTHER_DOCUMENTED requires documentedRegistry metadata.");
    }
    return {
      source: "tonalli-memo-1.0-indexer-public-read-model",
      sourceAvailability: "AVAILABLE",
      readiness: "READY",
      registry: {
        schemaVersion: 1,
        network: "ecash-mainnet",
        dynamicAliasResolution: "NOT_AVAILABLE",
        authorizedAddressSet: "OTHER_DOCUMENTED",
        documentedRegistry: snapshot.documentedRegistry
      },
      cryptographyPerformedByMcp: false
    };
  }
  return {
    source: "tonalli-memo-1.0-indexer-public-read-model",
    sourceAvailability: "AVAILABLE",
    readiness: "READY",
    registry: {
      schemaVersion: 1,
      network: "ecash-mainnet",
      dynamicAliasResolution: "NOT_AVAILABLE",
      authorizedAddressSet: "FIXTURE"
    },
    cryptographyPerformedByMcp: false
  };
}

export class ReadOnlyMemoService {
  private readonly source: ReadOnlyMemoSource;
  private readonly validator: ContractSchemaValidator;
  private readonly checkRateLimit: ((tool: ToolName) => boolean) | undefined;

  constructor(options: ReadOnlyMemoServiceOptions) {
    this.source = options.source;
    this.validator = options.validator ?? getSharedSchemaValidator();
    this.checkRateLimit = options.checkRateLimit;
  }

  public async listMemos(rawInput: unknown): Promise<ListMemosOutput> {
    if (this.checkRateLimit && !this.checkRateLimit("list_memos")) {
      return buildErrorOutput("list_memos", "RATE_LIMIT_EXCEEDED");
    }

    const inputCheck = validateListMemosInput(rawInput, this.validator);
    if (!inputCheck.ok) {
      if (inputCheck.code === "INVALID_CURSOR") {
        return buildErrorOutput("list_memos", "INVALID_CURSOR");
      }
      return buildErrorOutput("list_memos", "INVALID_INPUT");
    }
    const input = inputCheck.value;

    let ready = false;
    try {
      ready = await this.source.isReady();
    } catch {
      return buildUnavailableOutput("list_memos", "INDEXER_UNAVAILABLE");
    }
    if (!ready) {
      return buildUnavailableOutput("list_memos", "INDEXER_UNAVAILABLE");
    }

    let registrySnapshot: RegistrySnapshot;
    try {
      registrySnapshot = await this.source.getRegistrySnapshot();
    } catch {
      return buildErrorOutput("list_memos", "INTERNAL_ERROR");
    }

    let sourceResult;
    try {
      const listParams: {
        readonly limit: number;
        readonly cursor?: string;
        readonly protocol?: "TM0" | "TM1";
      } = {
        limit: input.limit,
        ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
        ...(input.protocol !== undefined ? { protocol: input.protocol } : {})
      };
      sourceResult = await this.source.listMemos(listParams);
    } catch {
      return buildUnavailableOutput("list_memos", "INDEXER_UNAVAILABLE");
    }

    if (sourceResult.status === "UNAVAILABLE") {
      return buildUnavailableOutput("list_memos", "INDEXER_UNAVAILABLE");
    }
    if (sourceResult.status === "MALFORMED") {
      return buildErrorOutput("list_memos", "INTERNAL_ERROR");
    }
    if (sourceResult.status === "INVALID_CURSOR") {
      return buildErrorOutput("list_memos", "INVALID_CURSOR");
    }

    const items = sourceResult.items;
    let page: PageInfo;
    if (
      sourceResult.supportsContinuation &&
      sourceResult.nextCursor !== null
    ) {
      if (!CURSOR_PATTERN.test(sourceResult.nextCursor)) {
        return buildErrorOutput("list_memos", "INTERNAL_ERROR");
      }
      page = {
        order: "INDEXER_VERIFIED_FEED",
        selection: "INDEXER_VERIFIED_ACTIVE_ONLY",
        chainCompleteness: "NOT_ASSERTED",
        status: "CONTINUABLE",
        more: "HAS_MORE",
        nextCursor: sourceResult.nextCursor
      };
    } else if (sourceResult.queryCompleted && items.length < input.limit) {
      page = {
        order: "INDEXER_VERIFIED_FEED",
        selection: "INDEXER_VERIFIED_ACTIVE_ONLY",
        chainCompleteness: "NOT_ASSERTED",
        status: "EXHAUSTED",
        more: "EXHAUSTED",
        nextCursor: null
      };
    } else {
      page = {
        order: "INDEXER_VERIFIED_FEED",
        selection: "INDEXER_VERIFIED_ACTIVE_ONLY",
        chainCompleteness: "NOT_ASSERTED",
        status: "BOUNDED_WITHOUT_CONTINUATION",
        more: "UNKNOWN",
        nextCursor: null
      };
    }

    let provenance: Provenance;
    try {
      provenance = buildProvenance(registrySnapshot);
    } catch {
      return buildErrorOutput("list_memos", "INTERNAL_ERROR");
    }

    const output: ListMemosOutput = {
      contractVersion: CONTRACT_VERSION,
      tool: "list_memos",
      outcome: "success",
      limits: LIMITS,
      authority: AUTHORITY,
      notAsserted: NOT_ASSERTED,
      provenance,
      limit: input.limit,
      itemCount: items.length,
      items,
      page,
      observationClass: "INDEX_PAGE"
    };

    const invariantCheck = enforceOutputInvariants("list_memos", output, this.validator, {
      requestedLimit: input.limit,
      ...(input.protocol !== undefined ? { requestedProtocol: input.protocol } : {})
    });
    if (!invariantCheck.ok) {
      return buildErrorOutput("list_memos", "INTERNAL_ERROR");
    }

    return output;
  }

  public async getMemoByTxid(rawInput: unknown): Promise<GetMemoByTxidOutput> {
    if (this.checkRateLimit && !this.checkRateLimit("get_memo_by_txid")) {
      return buildErrorOutput("get_memo_by_txid", "RATE_LIMIT_EXCEEDED");
    }

    const inputCheck = validateGetMemoByTxidInput(rawInput, this.validator);
    if (!inputCheck.ok) {
      if (inputCheck.code === "INVALID_TXID") {
        return buildErrorOutput("get_memo_by_txid", "INVALID_TXID");
      }
      return buildErrorOutput("get_memo_by_txid", "INVALID_INPUT");
    }
    const { txid } = inputCheck.value;

    let ready = false;
    try {
      ready = await this.source.isReady();
    } catch {
      return buildUnavailableOutput("get_memo_by_txid", "INDEXER_UNAVAILABLE");
    }
    if (!ready) {
      return buildUnavailableOutput("get_memo_by_txid", "INDEXER_UNAVAILABLE");
    }

    let registrySnapshot: RegistrySnapshot;
    try {
      registrySnapshot = await this.source.getRegistrySnapshot();
    } catch {
      return buildErrorOutput("get_memo_by_txid", "INTERNAL_ERROR");
    }

    let sourceResult;
    try {
      sourceResult = await this.source.getMemoByTxid(txid);
    } catch {
      return buildUnavailableOutput("get_memo_by_txid", "INDEXER_UNAVAILABLE");
    }

    if (sourceResult.status === "UNAVAILABLE") {
      return buildUnavailableOutput("get_memo_by_txid", "INDEXER_UNAVAILABLE");
    }
    if (sourceResult.status === "MALFORMED") {
      return buildErrorOutput("get_memo_by_txid", "INTERNAL_ERROR");
    }
    if (sourceResult.status === "ABSENT") {
      return buildErrorOutput("get_memo_by_txid", "MEMO_NOT_FOUND");
    }

    let provenance: Provenance;
    try {
      provenance = buildProvenance(registrySnapshot);
    } catch {
      return buildErrorOutput("get_memo_by_txid", "INTERNAL_ERROR");
    }

    const { transaction, verification } = sourceResult.record;
    const output: GetMemoByTxidOutput =
      verification === null
        ? {
            contractVersion: CONTRACT_VERSION,
            tool: "get_memo_by_txid",
            outcome: "success",
            limits: LIMITS,
            authority: AUTHORITY,
            notAsserted: NOT_ASSERTED,
            provenance,
            txid,
            indexPresence: "PRESENT",
            transaction,
            verification: null,
            observationClass: "INDEX_PRESENT_VERIFICATION_ABSENT"
          }
        : {
            contractVersion: CONTRACT_VERSION,
            tool: "get_memo_by_txid",
            outcome: "success",
            limits: LIMITS,
            authority: AUTHORITY,
            notAsserted: NOT_ASSERTED,
            provenance,
            txid,
            indexPresence: "PRESENT",
            transaction,
            verification,
            observationClass: "INDEX_PRESENT_VERIFICATION_RECORD"
          };

    const invariantCheck = enforceOutputInvariants(
      "get_memo_by_txid",
      output,
      this.validator,
      { requestedTxid: txid }
    );
    if (!invariantCheck.ok) {
      return buildErrorOutput("get_memo_by_txid", "INTERNAL_ERROR");
    }

    return output;
  }

  public async verifyMemoIdentity(
    rawInput: unknown
  ): Promise<VerifyMemoIdentityOutput> {
    if (this.checkRateLimit && !this.checkRateLimit("verify_memo_identity")) {
      return buildErrorOutput("verify_memo_identity", "RATE_LIMIT_EXCEEDED");
    }

    const inputCheck = validateVerifyMemoIdentityInput(rawInput, this.validator);
    if (!inputCheck.ok) {
      switch (inputCheck.code) {
        case "INVALID_TXID":
          return buildErrorOutput("verify_memo_identity", "INVALID_TXID");
        case "INVALID_ALIAS":
          return buildErrorOutput("verify_memo_identity", "INVALID_ALIAS");
        case "INVALID_ADDRESS":
          return buildErrorOutput("verify_memo_identity", "INVALID_ADDRESS");
        default:
          return buildErrorOutput("verify_memo_identity", "INVALID_INPUT");
      }
    }
    const input = inputCheck.value;

    const expectedAliasProfile =
      input.expectedAlias !== undefined
        ? STATIC_ALIAS_TO_PROFILE[input.expectedAlias]
        : undefined;

    if (input.expectedAlias !== undefined && expectedAliasProfile === undefined) {
      return buildUnavailableOutput(
        "verify_memo_identity",
        "ALIAS_RESOLVER_UNAVAILABLE"
      );
    }

    let ready = false;
    try {
      ready = await this.source.isReady();
    } catch {
      return buildUnavailableOutput(
        "verify_memo_identity",
        "INDEXER_UNAVAILABLE"
      );
    }
    if (!ready) {
      return buildUnavailableOutput(
        "verify_memo_identity",
        "INDEXER_UNAVAILABLE"
      );
    }

    let registrySnapshot: RegistrySnapshot;
    try {
      registrySnapshot = await this.source.getRegistrySnapshot();
    } catch {
      return buildErrorOutput("verify_memo_identity", "INTERNAL_ERROR");
    }

    let sourceResult;
    try {
      sourceResult = await this.source.getMemoByTxid(input.txid);
    } catch {
      return buildUnavailableOutput(
        "verify_memo_identity",
        "INDEXER_UNAVAILABLE"
      );
    }

    if (sourceResult.status === "UNAVAILABLE") {
      return buildUnavailableOutput(
        "verify_memo_identity",
        "INDEXER_UNAVAILABLE"
      );
    }
    if (sourceResult.status === "MALFORMED") {
      return buildErrorOutput("verify_memo_identity", "INTERNAL_ERROR");
    }
    if (sourceResult.status === "ABSENT") {
      return buildErrorOutput("verify_memo_identity", "MEMO_NOT_FOUND");
    }

    const recordTxid = sourceResult.record.transaction?.txid;
    if (
      typeof recordTxid !== "string" ||
      !TXID_PATTERN.test(recordTxid) ||
      recordTxid !== input.txid
    ) {
      return buildErrorOutput("verify_memo_identity", "INTERNAL_ERROR");
    }

    let provenance: Provenance;
    try {
      provenance = buildProvenance(registrySnapshot);
    } catch {
      return buildErrorOutput("verify_memo_identity", "INTERNAL_ERROR");
    }

    const { verification } = sourceResult.record;
    if (verification !== null) {
      const protocolIdentityValid =
        verification.status === "VERIFIED"
          ? isAdmittedProtocolIdentity(verification)
          : isStoredIdentityValid(verification);
      if (!protocolIdentityValid) {
        return buildErrorOutput("verify_memo_identity", "INTERNAL_ERROR");
      }
    }

    const aliasSource =
      input.expectedAlias !== undefined ? "STATIC_REGISTRY_V0" : "NOT_CONSULTED";

    let output: VerifyMemoIdentityOutput;

    if (verification === null) {
      output = {
        contractVersion: CONTRACT_VERSION,
        tool: "verify_memo_identity",
        outcome: "success",
        limits: LIMITS,
        authority: AUTHORITY,
        notAsserted: NOT_ASSERTED,
        provenance,
        txid: input.txid,
        indexPresence: "PRESENT",
        aliasExistence: "NOT_ASSERTED",
        indexerStatus: null,
        determination: "NO_MATCH",
        reason: "NO_STORED_VERIFICATION",
        excludedProofs: EXCLUDED_PROOFS,
        cryptographicVerification: "NOT_PERFORMED",
        addressComparison:
          input.expectedAddress !== undefined ? "NOT_APPLICABLE" : "NOT_REQUESTED",
        aliasSource,
        negativeMeaning: "COMPARISON_FAILED_WITHIN_SCOPE",
        observationClass: "INDEX_PRESENT_VERIFICATION_ABSENT"
      };
    } else {
      const makeNoMatch = (
        reason: Exclude<NoMatchReason, "NO_STORED_VERIFICATION">,
        addressComparison: "EXACT_STRING" | "NOT_REQUESTED" | "NOT_APPLICABLE"
      ): VerifyMemoIdentityOutput => ({
        contractVersion: CONTRACT_VERSION,
        tool: "verify_memo_identity",
        outcome: "success",
        limits: LIMITS,
        authority: AUTHORITY,
        notAsserted: NOT_ASSERTED,
        provenance,
        txid: input.txid,
        indexPresence: "PRESENT",
        aliasExistence: "NOT_ASSERTED",
        indexerStatus: verification.status,
        determination: "NO_MATCH",
        reason,
        excludedProofs: EXCLUDED_PROOFS,
        cryptographicVerification: "NOT_PERFORMED",
        addressComparison,
        aliasSource,
        negativeMeaning: "COMPARISON_FAILED_WITHIN_SCOPE",
        observationClass: "INDEX_PRESENT_VERIFICATION_RECORD"
      });

      const defaultAddrComp =
        input.expectedAddress !== undefined ? "NOT_APPLICABLE" : "NOT_REQUESTED";

      if (verification.status === "NO_MEMO") {
        output = makeNoMatch("NO_MEMO", defaultAddrComp);
      } else if (verification.status !== "VERIFIED") {
        output = makeNoMatch("INDEXER_STATUS_NOT_VERIFIED", defaultAddrComp);
      } else if (verification.authorizingAddress === null) {
        output = makeNoMatch("NO_AUTHORIZING_ADDRESS", defaultAddrComp);
      } else if (
        expectedAliasProfile !== undefined &&
        input.expectedProfileCode !== undefined &&
        expectedAliasProfile !== input.expectedProfileCode
      ) {
        output = makeNoMatch("ALIAS_PROFILE_MISMATCH", defaultAddrComp);
      } else if (
        expectedAliasProfile !== undefined &&
        verification.profileCode !== expectedAliasProfile
      ) {
        output = makeNoMatch("ALIAS_PROFILE_MISMATCH", defaultAddrComp);
      } else if (
        input.expectedProfileCode !== undefined &&
        verification.profileCode !== input.expectedProfileCode
      ) {
        output = makeNoMatch("EXPECTATION_MISMATCH", defaultAddrComp);
      } else if (
        input.expectedAddress !== undefined &&
        verification.authorizingAddress !== input.expectedAddress
      ) {
        output = makeNoMatch("EXPECTATION_MISMATCH", "EXACT_STRING");
      } else {
        const effectiveProfile =
          input.expectedProfileCode ??
          expectedAliasProfile ??
          verification.profileCode;

        if (
          registrySnapshot.authorizedAddressSet === "EMPTY_AT_REFERENCE_SHA" ||
          effectiveProfile === null ||
          !registrySnapshot.authorizedAddressesByProfile[effectiveProfile].includes(
            verification.authorizingAddress
          )
        ) {
          output = makeNoMatch(
            "REGISTRY_ADDRESS_NOT_LISTED",
            input.expectedAddress !== undefined ? "EXACT_STRING" : "NOT_REQUESTED"
          );
        } else {
          let matchProvenance: MatchProvenance;
          try {
            matchProvenance = buildMatchProvenance(registrySnapshot);
          } catch {
            return buildErrorOutput("verify_memo_identity", "INTERNAL_ERROR");
          }

          output = {
            contractVersion: CONTRACT_VERSION,
            tool: "verify_memo_identity",
            outcome: "success",
            limits: LIMITS,
            authority: AUTHORITY,
            notAsserted: NOT_ASSERTED,
            provenance: matchProvenance,
            txid: input.txid,
            indexPresence: "PRESENT",
            aliasExistence: "NOT_ASSERTED",
            indexerStatus: "VERIFIED",
            determination: "MATCH",
            matchScope: "STATIC_REGISTRY_AND_INDEXER_ADDRESS",
            excludedProofs: EXCLUDED_PROOFS,
            cryptographicVerification: "NOT_PERFORMED",
            addressComparison: "EXACT_STRING",
            aliasSource: "STATIC_REGISTRY_V0",
            observationClass: "INDEX_PRESENT_VERIFICATION_RECORD"
          };
        }
      }
    }

    const invariantCheck = enforceOutputInvariants(
      "verify_memo_identity",
      output,
      this.validator,
      { requestedTxid: input.txid }
    );
    if (!invariantCheck.ok) {
      return buildErrorOutput("verify_memo_identity", "INTERNAL_ERROR");
    }

    return output;
  }
}
