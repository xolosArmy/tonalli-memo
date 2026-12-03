export type ContractVersion = "tm-mcp-0";
export type McpProtocolVersion = "2026-07-28";
export type ToolName =
  | "list_memos"
  | "get_memo_by_txid"
  | "verify_memo_identity";

export type ProtocolName = "TM0" | "TM1";
export type ProfileCode = "xa" | "ty" | "tw" | "em";
export type ChainStatus = "confirmed" | "unconfirmed";
export type VerificationStatus =
  | "VERIFIED"
  | "UNAUTHORIZED"
  | "NO_MEMO"
  | "INVALID_MEMO"
  | "MULTIPLE_MEMOS";

export type EventType = "p" | "s" | "POST";
export type AuthorizedAddressSetKind =
  | "EMPTY_AT_REFERENCE_SHA"
  | "FIXTURE"
  | "OTHER_DOCUMENTED";

export type ObservationClass =
  | "INDEX_PAGE"
  | "INDEX_PRESENT_VERIFICATION_RECORD"
  | "INDEX_PRESENT_VERIFICATION_ABSENT"
  | "INDEX_ABSENT"
  | "SOURCE_UNAVAILABLE"
  | "NOT_ASSERTED";

export interface Limits {
  readonly maxItems: 50;
  readonly maxCursorCharacters: 512;
  readonly maxSerializedResponseBytes: 65536;
  readonly silentTruncation: "FORBIDDEN";
}

export interface Authority {
  readonly read: true;
  readonly write: false;
  readonly sign: false;
  readonly broadcast: false;
  readonly cryptography: false;
  readonly fetchRemoteContent: false;
  readonly tmComm: false;
  readonly memo2: false;
  readonly queryChronik: false;
}

export interface NotAsserted {
  readonly chainPresence: "NOT_ASSERTED";
  readonly identityProof: "NOT_ASSERTED";
  readonly dynamicAliasExistence: "NOT_ASSERTED";
  readonly signature: "NOT_PERFORMED";
  readonly cashAddrChecksum: "NOT_PERFORMED";
}

export interface ExcludedProofs {
  readonly signature: true;
  readonly chainConsensus: true;
  readonly dynamicAlias: true;
  readonly cashAddrChecksum: true;
  readonly tmComm: true;
  readonly memo2: true;
}

export interface DocumentedRegistry {
  readonly reference: string;
  readonly sha256: string;
  readonly authorization: string;
}

export interface RegistryProvenanceEmptyOrFixture {
  readonly schemaVersion: 1;
  readonly network: "ecash-mainnet";
  readonly dynamicAliasResolution: "NOT_AVAILABLE";
  readonly authorizedAddressSet: "EMPTY_AT_REFERENCE_SHA" | "FIXTURE";
}

export interface RegistryProvenanceDocumented {
  readonly schemaVersion: 1;
  readonly network: "ecash-mainnet";
  readonly dynamicAliasResolution: "NOT_AVAILABLE";
  readonly authorizedAddressSet: "OTHER_DOCUMENTED";
  readonly documentedRegistry: DocumentedRegistry;
}

export type RegistryProvenance =
  | RegistryProvenanceEmptyOrFixture
  | RegistryProvenanceDocumented;

export interface MatchRegistryProvenanceFixture {
  readonly schemaVersion: 1;
  readonly network: "ecash-mainnet";
  readonly dynamicAliasResolution: "NOT_AVAILABLE";
  readonly authorizedAddressSet: "FIXTURE";
}

export type MatchRegistryProvenance =
  | MatchRegistryProvenanceFixture
  | RegistryProvenanceDocumented;

export interface Provenance {
  readonly source: "tonalli-memo-1.0-indexer-public-read-model";
  readonly sourceAvailability: "AVAILABLE";
  readonly readiness: "READY";
  readonly registry: RegistryProvenance;
  readonly cryptographyPerformedByMcp: false;
}

export interface MatchProvenance {
  readonly source: "tonalli-memo-1.0-indexer-public-read-model";
  readonly sourceAvailability: "AVAILABLE";
  readonly readiness: "READY";
  readonly registry: MatchRegistryProvenance;
  readonly cryptographyPerformedByMcp: false;
}

export interface UntrustedPublicContent {
  readonly trust: "UNTRUSTED_CHAIN_DATA";
  readonly instructionStatus: "NOT_INSTRUCTIONS";
  readonly payload: string;
  readonly displayPayload: string | null;
}

export interface NftAttachment {
  readonly type: "NFT";
  readonly tokenId: string;
  readonly ownership: "VERIFIED_AT_INDEXING" | "UNVERIFIED";
  readonly ownershipMeaning: "INDEXER_OBSERVATION_AT_INDEXING_TIME";
  readonly dereference: "FORBIDDEN";
}

export type Tm0Candidate = {
  readonly protocol: "TM0";
  readonly outputIndex: number;
  readonly pushIndex: number;
};

export type Tm1Candidate = {
  readonly protocol: "TM1";
  readonly outputIndex: number;
};

export type Candidate = Tm0Candidate | Tm1Candidate | null;

export interface Tm1Authorship {
  readonly publicKeyHashHex: string;
  readonly sighashByte: 65 | 193;
  readonly trustModel: "trusted-chronik";
}

export interface ListMemosInput {
  readonly limit: number;
  readonly cursor?: string;
  readonly protocol?: ProtocolName;
}

export interface GetMemoByTxidInput {
  readonly txid: string;
}

export interface VerifyMemoIdentityInput {
  readonly txid: string;
  readonly expectedAlias?: string;
  readonly expectedAddress?: string;
  readonly expectedProfileCode?: ProfileCode;
}

export interface MemoListItemBase {
  readonly txid: string;
  readonly chainStatus: ChainStatus;
  readonly blockHeight: number | null;
  readonly blockHash: string | null;
  readonly indexerStatus: "VERIFIED";
  readonly profileCode: ProfileCode | null;
  readonly byteLength: number | null;
  readonly candidate: Candidate;
  readonly authorizingAddress: string | null;
  readonly authorizingInputIndex: number | null;
  readonly evaluationHeight: number | null;
  readonly tm1Authorship: Tm1Authorship | null;
  readonly attachment: NftAttachment | null;
  readonly untrustedPublicContent: UntrustedPublicContent;
}

export interface Tm0MemoListItem extends MemoListItemBase {
  readonly protocol: "TM0";
  readonly protocolVersion: 0;
  readonly eventType: "p" | "s";
}

export interface Tm1MemoListItem extends MemoListItemBase {
  readonly protocol: "TM1";
  readonly protocolVersion: 1;
  readonly eventType: "POST";
}

export type MemoListItem = Tm0MemoListItem | Tm1MemoListItem;

export type PageInfo =
  | {
      readonly order: "INDEXER_VERIFIED_FEED";
      readonly selection: "INDEXER_VERIFIED_ACTIVE_ONLY";
      readonly chainCompleteness: "NOT_ASSERTED";
      readonly status: "CONTINUABLE";
      readonly more: "HAS_MORE";
      readonly nextCursor: string;
    }
  | {
      readonly order: "INDEXER_VERIFIED_FEED";
      readonly selection: "INDEXER_VERIFIED_ACTIVE_ONLY";
      readonly chainCompleteness: "NOT_ASSERTED";
      readonly status: "EXHAUSTED";
      readonly more: "EXHAUSTED";
      readonly nextCursor: null;
    }
  | {
      readonly order: "INDEXER_VERIFIED_FEED";
      readonly selection: "INDEXER_VERIFIED_ACTIVE_ONLY";
      readonly chainCompleteness: "NOT_ASSERTED";
      readonly status: "BOUNDED_WITHOUT_CONTINUATION";
      readonly more: "UNKNOWN";
      readonly nextCursor: null;
    };

export interface ListMemosSuccessOutput {
  readonly contractVersion: ContractVersion;
  readonly tool: "list_memos";
  readonly outcome: "success";
  readonly limits: Limits;
  readonly authority: Authority;
  readonly notAsserted: NotAsserted;
  readonly provenance: Provenance;
  readonly limit: number;
  readonly itemCount: number;
  readonly items: readonly MemoListItem[];
  readonly page: PageInfo;
  readonly observationClass: "INDEX_PAGE";
}

export interface MemoTransactionSummary {
  readonly txid: string;
  readonly chainStatus: ChainStatus;
  readonly isCoinbase: boolean;
  readonly isFinal: boolean;
  readonly blockHeight: number | null;
  readonly blockHash: string | null;
  readonly blockTimestamp: number | null;
  readonly firstSeenAt: number | null;
  readonly firstIndexedAt: number;
  readonly updatedAt: number;
}

export interface MemoVerificationRecord {
  readonly status: VerificationStatus;
  readonly protocol: ProtocolName;
  readonly protocolVersion: 0 | 1 | null;
  readonly eventType: EventType | null;
  readonly profileCode: ProfileCode | null;
  readonly byteLength: number | null;
  readonly candidate: Candidate;
  readonly authorizingAddress: string | null;
  readonly authorizingInputIndex: number | null;
  readonly evaluationHeight: number | null;
  readonly tm1Authorship: Tm1Authorship | null;
  readonly attachment: NftAttachment | null;
  readonly untrustedPublicContent: UntrustedPublicContent;
}

export interface GetMemoByTxidSuccessWithRecord {
  readonly contractVersion: ContractVersion;
  readonly tool: "get_memo_by_txid";
  readonly outcome: "success";
  readonly limits: Limits;
  readonly authority: Authority;
  readonly notAsserted: NotAsserted;
  readonly provenance: Provenance;
  readonly txid: string;
  readonly indexPresence: "PRESENT";
  readonly transaction: MemoTransactionSummary;
  readonly verification: MemoVerificationRecord;
  readonly observationClass: "INDEX_PRESENT_VERIFICATION_RECORD";
}

export interface GetMemoByTxidSuccessWithoutRecord {
  readonly contractVersion: ContractVersion;
  readonly tool: "get_memo_by_txid";
  readonly outcome: "success";
  readonly limits: Limits;
  readonly authority: Authority;
  readonly notAsserted: NotAsserted;
  readonly provenance: Provenance;
  readonly txid: string;
  readonly indexPresence: "PRESENT";
  readonly transaction: MemoTransactionSummary;
  readonly verification: null;
  readonly observationClass: "INDEX_PRESENT_VERIFICATION_ABSENT";
}

export type GetMemoByTxidSuccessOutput =
  | GetMemoByTxidSuccessWithRecord
  | GetMemoByTxidSuccessWithoutRecord;

export type NoMatchReason =
  | "EXPECTATION_MISMATCH"
  | "NO_STORED_VERIFICATION"
  | "NO_AUTHORIZING_ADDRESS"
  | "INDEXER_STATUS_NOT_VERIFIED"
  | "ALIAS_PROFILE_MISMATCH"
  | "NO_MEMO"
  | "REGISTRY_ADDRESS_NOT_LISTED";

export interface VerifyMemoIdentityMatchOutput {
  readonly contractVersion: ContractVersion;
  readonly tool: "verify_memo_identity";
  readonly outcome: "success";
  readonly limits: Limits;
  readonly authority: Authority;
  readonly notAsserted: NotAsserted;
  readonly provenance: MatchProvenance;
  readonly txid: string;
  readonly indexPresence: "PRESENT";
  readonly aliasExistence: "NOT_ASSERTED";
  readonly indexerStatus: "VERIFIED";
  readonly determination: "MATCH";
  readonly matchScope: "STATIC_REGISTRY_AND_INDEXER_ADDRESS";
  readonly excludedProofs: ExcludedProofs;
  readonly cryptographicVerification: "NOT_PERFORMED";
  readonly addressComparison: "EXACT_STRING";
  readonly aliasSource: "STATIC_REGISTRY_V0";
  readonly observationClass: "INDEX_PRESENT_VERIFICATION_RECORD";
}

export interface VerifyMemoIdentityNoMatchNoStoredVerification {
  readonly contractVersion: ContractVersion;
  readonly tool: "verify_memo_identity";
  readonly outcome: "success";
  readonly limits: Limits;
  readonly authority: Authority;
  readonly notAsserted: NotAsserted;
  readonly provenance: Provenance;
  readonly txid: string;
  readonly indexPresence: "PRESENT";
  readonly aliasExistence: "NOT_ASSERTED";
  readonly indexerStatus: null;
  readonly determination: "NO_MATCH";
  readonly reason: "NO_STORED_VERIFICATION";
  readonly excludedProofs: ExcludedProofs;
  readonly cryptographicVerification: "NOT_PERFORMED";
  readonly addressComparison: "EXACT_STRING" | "NOT_REQUESTED" | "NOT_APPLICABLE";
  readonly aliasSource: "STATIC_REGISTRY_V0" | "NOT_CONSULTED";
  readonly negativeMeaning: "COMPARISON_FAILED_WITHIN_SCOPE";
  readonly observationClass: "INDEX_PRESENT_VERIFICATION_ABSENT";
}

export interface VerifyMemoIdentityNoMatchWithRecord {
  readonly contractVersion: ContractVersion;
  readonly tool: "verify_memo_identity";
  readonly outcome: "success";
  readonly limits: Limits;
  readonly authority: Authority;
  readonly notAsserted: NotAsserted;
  readonly provenance: Provenance;
  readonly txid: string;
  readonly indexPresence: "PRESENT";
  readonly aliasExistence: "NOT_ASSERTED";
  readonly indexerStatus: VerificationStatus;
  readonly determination: "NO_MATCH";
  readonly reason: Exclude<NoMatchReason, "NO_STORED_VERIFICATION">;
  readonly excludedProofs: ExcludedProofs;
  readonly cryptographicVerification: "NOT_PERFORMED";
  readonly addressComparison: "EXACT_STRING" | "NOT_REQUESTED" | "NOT_APPLICABLE";
  readonly aliasSource: "STATIC_REGISTRY_V0" | "NOT_CONSULTED";
  readonly negativeMeaning: "COMPARISON_FAILED_WITHIN_SCOPE";
  readonly observationClass: "INDEX_PRESENT_VERIFICATION_RECORD";
}

export type VerifyMemoIdentitySuccessOutput =
  | VerifyMemoIdentityMatchOutput
  | VerifyMemoIdentityNoMatchNoStoredVerification
  | VerifyMemoIdentityNoMatchWithRecord;

export type ErrorCode =
  | "INVALID_INPUT"
  | "INVALID_TXID"
  | "INVALID_CURSOR"
  | "INVALID_ALIAS"
  | "INVALID_ADDRESS"
  | "MEMO_NOT_FOUND"
  | "RATE_LIMIT_EXCEEDED"
  | "RESPONSE_LIMIT_EXCEEDED"
  | "INTERNAL_ERROR";

export type UnavailableCode =
  | "INDEXER_UNAVAILABLE"
  | "ALIAS_RESOLVER_UNAVAILABLE";

export interface ToolErrorOrUnavailableOutput<
  TTool extends ToolName = ToolName,
  TOutcome extends "error" | "unavailable" = "error" | "unavailable",
  TCode extends ErrorCode | UnavailableCode = ErrorCode | UnavailableCode
> {
  readonly contractVersion: ContractVersion;
  readonly tool: TTool;
  readonly outcome: TOutcome;
  readonly code: TCode;
  readonly message: string;
  readonly limits: Limits;
  readonly authority: Authority;
  readonly notAsserted: NotAsserted;
  readonly indexPresence: "ABSENT" | "NOT_ASSERTED";
  readonly aliasExistence: "NOT_ASSERTED";
  readonly observationClass: "INDEX_ABSENT" | "SOURCE_UNAVAILABLE" | "NOT_ASSERTED";
}

export type ListMemosOutput =
  | ListMemosSuccessOutput
  | ToolErrorOrUnavailableOutput<
      "list_memos",
      "error",
      | "INVALID_INPUT"
      | "INVALID_CURSOR"
      | "RATE_LIMIT_EXCEEDED"
      | "RESPONSE_LIMIT_EXCEEDED"
      | "INTERNAL_ERROR"
    >
  | ToolErrorOrUnavailableOutput<
      "list_memos",
      "unavailable",
      "INDEXER_UNAVAILABLE"
    >;

export type GetMemoByTxidOutput =
  | GetMemoByTxidSuccessOutput
  | ToolErrorOrUnavailableOutput<
      "get_memo_by_txid",
      "error",
      | "INVALID_INPUT"
      | "INVALID_TXID"
      | "MEMO_NOT_FOUND"
      | "RATE_LIMIT_EXCEEDED"
      | "RESPONSE_LIMIT_EXCEEDED"
      | "INTERNAL_ERROR"
    >
  | ToolErrorOrUnavailableOutput<
      "get_memo_by_txid",
      "unavailable",
      "INDEXER_UNAVAILABLE"
    >;

export type VerifyMemoIdentityOutput =
  | VerifyMemoIdentitySuccessOutput
  | ToolErrorOrUnavailableOutput<
      "verify_memo_identity",
      "error",
      | "INVALID_INPUT"
      | "INVALID_TXID"
      | "INVALID_ALIAS"
      | "INVALID_ADDRESS"
      | "MEMO_NOT_FOUND"
      | "RATE_LIMIT_EXCEEDED"
      | "RESPONSE_LIMIT_EXCEEDED"
      | "INTERNAL_ERROR"
    >
  | ToolErrorOrUnavailableOutput<
      "verify_memo_identity",
      "unavailable",
      "INDEXER_UNAVAILABLE" | "ALIAS_RESOLVER_UNAVAILABLE"
    >;

export type AnyToolOutput =
  | ListMemosOutput
  | GetMemoByTxidOutput
  | VerifyMemoIdentityOutput;

export interface RegistrySnapshot {
  readonly schemaVersion: 1;
  readonly network: "ecash-mainnet";
  readonly authorizedAddressSet: AuthorizedAddressSetKind;
  readonly documentedRegistry?: DocumentedRegistry;
  readonly authorizedAddressesByProfile: Readonly<Record<ProfileCode, readonly string[]>>;
}

export interface SourceMemoRecord {
  readonly transaction: MemoTransactionSummary;
  readonly verification: MemoVerificationRecord | null;
}

export type SourceListResult =
  | {
      readonly status: "OK";
      readonly items: readonly MemoListItem[];
      readonly supportsContinuation: boolean;
      readonly queryCompleted: boolean;
      readonly nextCursor: string | null;
    }
  | {
      readonly status: "INVALID_CURSOR";
    }
  | {
      readonly status: "MALFORMED";
    }
  | {
      readonly status: "UNAVAILABLE";
    };

export type SourceGetByTxidResult =
  | {
      readonly status: "PRESENT";
      readonly record: SourceMemoRecord;
    }
  | {
      readonly status: "ABSENT";
    }
  | {
      readonly status: "MALFORMED";
    }
  | {
      readonly status: "UNAVAILABLE";
    };

export interface ReadOnlyMemoSource {
  isReady(): Promise<boolean> | boolean;
  getRegistrySnapshot(): Promise<RegistrySnapshot> | RegistrySnapshot;
  listMemos(params: {
    readonly limit: number;
    readonly cursor?: string;
    readonly protocol?: ProtocolName;
  }): Promise<SourceListResult> | SourceListResult;
  getMemoByTxid(txid: string): Promise<SourceGetByTxidResult> | SourceGetByTxidResult;
}

export interface CatalogBudgetError {
  readonly code: "CATALOG_EXCEEDS_UTF8_LIMIT";
  readonly message: string;
  readonly bytes: number;
  readonly limit: number;
}

export interface JsonRpcRequest {
  readonly jsonrpc: "2.0";
  readonly id?: string | number | null;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

export interface JsonRpcSuccessResponse {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly result: Record<string, unknown>;
}

export interface JsonRpcErrorObject {
  readonly code: number;
  readonly message: string;
  readonly data?: Record<string, unknown>;
}

export interface JsonRpcErrorResponse {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly error: JsonRpcErrorObject;
}

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;
