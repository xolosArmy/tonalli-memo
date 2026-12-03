# Tonalli Memo Read-Only MCP Integration (`@tonalli-memo/mcp`)

Read-only Model Context Protocol (`2026-07-28`) server package and normative JSON Schema (`TM-MCP-TOOLS.schema.json`) for Tonalli Memo 1.0 (`tm-mcp-0`).

## Scope & Security Model (Fail-Closed)

- **Strict Read-Only Authority:** Exposes exclusively three read-only tools in deterministic order:
  1. `list_memos` — deterministic pagination (`CONTINUABLE`, `EXHAUSTED`, `BOUNDED_WITHOUT_CONTINUATION`, `nextCursor`, `itemCount`).
  2. `get_memo_by_txid` — separates `INDEX_PRESENT_VERIFICATION_RECORD`, `INDEX_PRESENT_VERIFICATION_ABSENT`, `INDEX_ABSENT` (`MEMO_NOT_FOUND`), and `SOURCE_UNAVAILABLE` (`INDEXER_UNAVAILABLE`).
  3. `verify_memo_identity` — static registry (`v0`) + stored indexer observation comparison (`cryptographicVerification: "NOT_PERFORMED"`, dynamic aliases return `ALIAS_RESOLVER_UNAVAILABLE`).
- **Zero Write / Crypto / Network Escape Capabilities:** No signing, broadcasting, wallet/seed access, Chronik/RPC connections, SQLite access, admin tokens, or implicit URL/IPFS/NFT dereferencing.
- **Prompt Injection Isolation:** All on-chain memo content is wrapped in `untrustedPublicContent` with `trust: "UNTRUSTED_CHAIN_DATA"` and `instructionStatus: "NOT_INSTRUCTIONS"`.
- **Strict UTF-8 Budgets (No Silent Truncation):**
  - Tool response JSON-RPC message ceiling: `65536` UTF-8 bytes (`RESPONSE_LIMIT_EXCEEDED`), enforced on the complete serialized JSON-RPC message including `id` and error responses.
  - Tool catalog (`tools/list`) JSON-RPC message ceiling: `131072` UTF-8 bytes (`guardCatalog` -> `CATALOG_EXCEEDS_UTF8_LIMIT`).
- **Domain Isolation (G-01 to G-12):**
  - Positive protocol admission list: `TM0` (`0`, `p` | `s`) and `TM1` (`1`, `POST`).
  - Does not modify TM1 Core Protocol v1.0 binary format, does not interpret RFC-0001 / Memo 2.0 (`0x02`), and rejects derived social fields (`like`, `likes`, `likeCount`, `reply`, `replies`, `replyCount`, `tip`, `tips`, `tipAmount`, `socialAction`, `isReply`, `isLike`, `isTip`) and secret keys.
- **Decoupled Transports:** `ReadOnlyMemoService` (domain) and `ReadOnlyMcpServer` (MCP `2026-07-28` JSON-RPC 2.0 handler) are shared across:
  - **Local `stdio` transport:** `StdioMcpTransport` (newline-delimited JSON-RPC 2.0).
  - **Stateless Streamable HTTP transport (`POST /mcp`):** `createMcpHttpRequestListener` / `startMcpHttpServer` (rejects non-POST with `405`, enforces `Content-Type: application/json`, body size ceiling, secure-by-default `Origin` protection against DNS rebinding, mandatory MCP `2026-07-28` headers `MCP-Protocol-Version`, `Mcp-Method`, and `Mcp-Name` on `tools/call` with `-32020`/`-32022`, HTTP `404` for unknown RPC methods `-32601`, and ignores `Mcp-Session-Id` and `Last-Event-ID`).

## Real Indexer Read-Only Adapter (`IndexerHttpReadOnlyMemoSource`)

Connects strictly via HTTP `GET` to the public read model of `@tonalli-memo/indexer`:
- `GET /api/v1/ready`
- `GET /api/v1/feed?limit=...`
- `GET /api/v1/tx/:txid`

Never calls `POST /api/v1/index-requests`, `POST /api/v1/admin/index`, or reads `INDEX_API_TOKEN`. Fails closed with `INDEXER_UNAVAILABLE` on network errors/timeouts/unready state and `INTERNAL_ERROR` on malformed upstream payloads, TXID mismatches, forbidden derived fields, or non-admitted protocol combinations.

## Running Stateless Streamable HTTP (`POST /mcp`)

### Environment Variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `TONALLI_MCP_INDEXER_BASE_URL` | Yes | — | Public read-only base URL of `@tonalli-memo/indexer` (e.g. `http://127.0.0.1:3000`). |
| `TONALLI_MCP_HOST` | No | `127.0.0.1` | Bind host for the HTTP server (keep loopback behind a reverse proxy). |
| `TONALLI_MCP_PORT` | No | `3100` | Listening TCP port (`0..65535`). |
| `TONALLI_MCP_PATH` | No | `/mcp` | Single MCP endpoint pathname. |
| `TONALLI_MCP_INDEXER_TIMEOUT_MS` | No | `5000` | Upstream indexer HTTP timeout in ms (`100..60000`). |
| `TONALLI_MCP_MAX_BODY_BYTES` | No | `65536` | Max incoming JSON-RPC request body size in UTF-8 bytes. |
| `TONALLI_MCP_ALLOWED_ORIGINS` | No | *(empty — reject all `Origin` headers)* | Comma-separated exact `Origin` allowlist. Requests without an `Origin` header (CLI/server clients) are allowed; any request with an `Origin` header not listed here is rejected with HTTP `403`. |

### Local Launch

```bash
pnpm --filter @tonalli-memo/mcp build
TONALLI_MCP_INDEXER_BASE_URL=http://127.0.0.1:3000 \
TONALLI_MCP_HOST=127.0.0.1 \
TONALLI_MCP_PORT=3100 \
pnpm --filter @tonalli-memo/mcp start:http
```

### Connecting a Remote MCP Client (e.g., ChatGPT)

1. Expose the loopback `/mcp` endpoint behind an HTTPS reverse proxy (TLS termination, forwarding `POST /mcp` only).
2. Configure the remote MCP client with:
   - **Transport:** Streamable HTTP (stateless)
   - **URL:** `https://<your-domain>/mcp`
   - **Protocol Version:** `2026-07-28`
   - **Authentication:** None required for public read-only data (do not pass `INDEX_API_TOKEN` or wallet credentials).
3. Verify discovery with:
   ```bash
   curl -sS -X POST http://127.0.0.1:3100/mcp \
     -H 'Content-Type: application/json' \
     -H 'MCP-Protocol-Version: 2026-07-28' \
     -H 'Mcp-Method: server/discover' \
     -d '{"jsonrpc":"2.0","id":1,"method":"server/discover"}'
   ```

## Normative Schema

- [TM-MCP-TOOLS.schema.json](./TM-MCP-TOOLS.schema.json) — JSON Schema Draft 2020-12 validated at runtime with `ajv` (`ajv/dist/2020.js`).

## Local Verification

```bash
pnpm --filter @tonalli-memo/mcp typecheck
pnpm --filter @tonalli-memo/mcp test
pnpm --filter @tonalli-memo/mcp build
```
