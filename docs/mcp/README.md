# Tonalli Memo Read-Only MCP Integration (`@tonalli-memo/mcp`)

Read-only Model Context Protocol (`2026-07-28`) server package and normative JSON Schema (`TM-MCP-TOOLS.schema.json`) for Tonalli Memo 1.0 (`tm-mcp-0`).

## Scope & Security Model (Fail-Closed)

- **Strict Read-Only Authority:** Exposes exclusively three read-only tools in deterministic order:
  1. `list_memos` — deterministic pagination (`CONTINUABLE`, `EXHAUSTED`, `BOUNDED_WITHOUT_CONTINUATION`, `nextCursor`, `itemCount`).
  2. `get_memo_by_txid` — separates `INDEX_PRESENT_VERIFICATION_RECORD`, `INDEX_PRESENT_VERIFICATION_ABSENT`, `INDEX_ABSENT` (`MEMO_NOT_FOUND`), and `SOURCE_UNAVAILABLE` (`INDEXER_UNAVAILABLE`).
  3. `verify_memo_identity` — static registry (`v0`) + stored indexer observation comparison (`cryptographicVerification: "NOT_PERFORMED"`, dynamic aliases return `ALIAS_RESOLVER_UNAVAILABLE`).
- **Zero Write / Crypto / Network Capabilities:** No signing, broadcasting, wallet/seed access, Chronik/RPC connections, SQLite access, or implicit URL/IPFS/NFT dereferencing.
- **Prompt Injection Isolation:** All on-chain memo content is wrapped in `untrustedPublicContent` with `trust: "UNTRUSTED_CHAIN_DATA"` and `instructionStatus: "NOT_INSTRUCTIONS"`.
- **Strict UTF-8 Budgets (No Silent Truncation):**
  - Tool response JSON-RPC message ceiling: `65536` UTF-8 bytes (`RESPONSE_LIMIT_EXCEEDED`).
  - Tool catalog (`tools/list`) JSON-RPC message ceiling: `131072` UTF-8 bytes (`guardCatalog` -> `CATALOG_EXCEEDS_UTF8_LIMIT`).
- **Domain Isolation (G-01 to G-12):**
  - Positive protocol admission list: `TM0` (`0`, `p` | `s`) and `TM1` (`1`, `POST`).
  - Does not modify TM1 Core Protocol v1.0 binary format, does not interpret RFC-0001 / Memo 2.0 (`0x02`), and rejects derived social fields (`like`, `likes`, `likeCount`, `reply`, `replies`, `replyCount`, `tip`, `tips`, `tipAmount`, `socialAction`, `isReply`, `isLike`, `isTip`) and secret keys.
- **Decoupled Transport:** `ReadOnlyMemoService` (domain) is strictly separated from `ReadOnlyMcpServer` (JSON-RPC 2.0 MCP handler) and `StdioMcpTransport` (newline-delimited `stdio`).

## Normative Schema

- [TM-MCP-TOOLS.schema.json](./TM-MCP-TOOLS.schema.json) — JSON Schema Draft 2020-12 validated at runtime with `ajv` (`ajv/dist/2020.js`).

## Local Verification

```bash
pnpm --filter @tonalli-memo/mcp typecheck
pnpm --filter @tonalli-memo/mcp test
pnpm --filter @tonalli-memo/mcp build
```
