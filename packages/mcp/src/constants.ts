import type {
  Authority,
  ContractVersion,
  ErrorCode,
  ExcludedProofs,
  Limits,
  McpProtocolVersion,
  NotAsserted,
  ProfileCode,
  ToolName,
  UnavailableCode
} from "./types.js";

export const CONTRACT_VERSION: ContractVersion = "tm-mcp-0";
export const MCP_PROTOCOL_VERSION: McpProtocolVersion = "2026-07-28";

export const TOOL_ORDER: readonly ToolName[] = Object.freeze([
  "list_memos",
  "get_memo_by_txid",
  "verify_memo_identity"
]);

export const MAX_ITEMS_PER_PAGE = 50 as const;
export const MAX_CURSOR_CHARACTERS = 512 as const;
export const MAX_TOOL_RESPONSE_UTF8_BYTES = 65536 as const;
export const MAX_CATALOG_UTF8_BYTES = 131072 as const;

export const LIMITS: Limits = Object.freeze({
  maxItems: MAX_ITEMS_PER_PAGE,
  maxCursorCharacters: MAX_CURSOR_CHARACTERS,
  maxSerializedResponseBytes: MAX_TOOL_RESPONSE_UTF8_BYTES,
  silentTruncation: "FORBIDDEN"
});

export const AUTHORITY: Authority = Object.freeze({
  read: true,
  write: false,
  sign: false,
  broadcast: false,
  cryptography: false,
  fetchRemoteContent: false,
  tmComm: false,
  memo2: false,
  queryChronik: false
});

export const NOT_ASSERTED: NotAsserted = Object.freeze({
  chainPresence: "NOT_ASSERTED",
  identityProof: "NOT_ASSERTED",
  dynamicAliasExistence: "NOT_ASSERTED",
  signature: "NOT_PERFORMED",
  cashAddrChecksum: "NOT_PERFORMED"
});

export const EXCLUDED_PROOFS: ExcludedProofs = Object.freeze({
  signature: true,
  chainConsensus: true,
  dynamicAlias: true,
  cashAddrChecksum: true,
  tmComm: true,
  memo2: true
});

export const STATIC_REGISTRY_V0_PROFILES: Readonly<Record<ProfileCode, string>> = Object.freeze({
  xa: "xolosarmy.xec",
  ty: "teyolia.xec",
  tw: "tonalli.xec",
  em: "ecashmx.xec"
});

export const STATIC_ALIAS_TO_PROFILE: Readonly<Record<string, ProfileCode>> = Object.freeze({
  "xolosarmy.xec": "xa",
  "teyolia.xec": "ty",
  "tonalli.xec": "tw",
  "ecashmx.xec": "em"
});

export const FORBIDDEN_DERIVED_SOCIAL_FIELDS: ReadonlySet<string> = new Set([
  "like",
  "likes",
  "likeCount",
  "reply",
  "replies",
  "replyCount",
  "tip",
  "tips",
  "tipAmount",
  "socialAction",
  "isReply",
  "isLike",
  "isTip"
]);

export const FORBIDDEN_SECRET_KEYS: ReadonlySet<string> = new Set([
  "INDEX_API_TOKEN",
  "indexApiToken",
  "privateKey",
  "privateKeyHex",
  "privateKeyWif",
  "wif",
  "mnemonic",
  "seed",
  "seedPhrase",
  "xprv",
  "apiKey",
  "secret",
  "secretKey",
  "authToken",
  "bearerToken",
  "cookie",
  "sessionId"
]);

export const CURSOR_PATTERN = /^[\x21-\x7E]{1,512}(?!\n)(?!\r)$/;
export const TXID_PATTERN = /^[0-9a-f]{64}$/;
export const ALIAS_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\.xec$/;
export const ADDRESS_PATTERN = /^ecash:[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{42,90}$/;
export const PROFILE_CODE_PATTERN = /^(?:xa|ty|tw|em)$/;
export const FORBIDDEN_URI_SCHEME_PATTERN = /(?:https?:|ipfs:|ipns:)/i;

export const ERROR_MESSAGES: Readonly<Record<ErrorCode | UnavailableCode, string>> = Object.freeze({
  INVALID_INPUT: "The input does not match the tool contract.",
  INVALID_TXID: "The txid does not match the required 64-character lowercase hex form.",
  INVALID_CURSOR: "The cursor is not a cursor this server can accept.",
  INVALID_ALIAS: "The alias does not match the syntactic contract.",
  INVALID_ADDRESS: "The address does not match the syntactic contract.",
  MEMO_NOT_FOUND: "The indexer reported that this txid is absent from its index.",
  RATE_LIMIT_EXCEEDED: "The request exceeds the configured rate limit.",
  RESPONSE_LIMIT_EXCEEDED: "The serialized response would exceed 65536 UTF-8 bytes.",
  INTERNAL_ERROR: "The server could not produce a contract-valid result.",
  INDEXER_UNAVAILABLE: "The indexer could not be consulted.",
  ALIAS_RESOLVER_UNAVAILABLE: "Dynamic alias resolution is not available."
});
