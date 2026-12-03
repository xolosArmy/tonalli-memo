import { describe, expect, it } from "vitest";
import {
  FORBIDDEN_DERIVED_SOCIAL_FIELDS,
  MAX_CATALOG_UTF8_BYTES,
  TOOL_ORDER,
  findForbiddenDerivedSocialFields,
  findForbiddenSecretKeys,
  getSharedSchemaValidator,
  guardCatalog,
  validateGetMemoByTxidInput,
  validateListMemosInput,
  validateVerifyMemoIdentityInput
} from "../src/index.js";

const VALID_TXID = "a".repeat(64);
const VALID_ADDRESS = "ecash:qpzry9x8gf2tvdw0s3jn54khce6mua7lqpzry9x8gf2t";

describe("TM-MCP-TOOLS.schema.json contract & input precedence (G-01 / G-08)", () => {
  const validator = getSharedSchemaValidator();

  it("loads schema document and builds self-contained catalog under 131072 UTF-8 bytes", () => {
    const tools = validator.getCatalogTools();
    expect(tools.map((t) => t.name)).toEqual([...TOOL_ORDER]);

    const catalogMessage = {
      jsonrpc: "2.0",
      id: 1,
      result: {
        resultType: "complete",
        ttlMs: 1,
        cacheScope: "public",
        nextCursor: null,
        tools
      }
    };

    const guard = guardCatalog(catalogMessage, MAX_CATALOG_UTF8_BYTES);
    expect(guard.ok).toBe(true);
    if (guard.ok) {
      expect(guard.bytes).toBeGreaterThan(1000);
      expect(guard.bytes).toBeLessThanOrEqual(MAX_CATALOG_UTF8_BYTES);
    }
  });

  it("rejects oversized catalogs with structured CATALOG_EXCEEDS_UTF8_LIMIT error", () => {
    const oversized = { payload: "x".repeat(MAX_CATALOG_UTF8_BYTES + 10) };
    const guard = guardCatalog(oversized, MAX_CATALOG_UTF8_BYTES);
    expect(guard.ok).toBe(false);
    if (!guard.ok) {
      expect(guard.error.code).toBe("CATALOG_EXCEEDS_UTF8_LIMIT");
      expect(guard.error.bytes).toBeGreaterThan(MAX_CATALOG_UTF8_BYTES);
      expect(guard.error.limit).toBe(MAX_CATALOG_UTF8_BYTES);
    }
  });

  it("enforces list_memos input validation and cursor ECMA-262 pattern", () => {
    expect(validateListMemosInput({ limit: 1 }, validator)).toEqual({
      ok: true,
      value: { limit: 1 }
    });
    expect(validateListMemosInput({ limit: 50, protocol: "TM1" }, validator)).toEqual({
      ok: true,
      value: { limit: 50, protocol: "TM1" }
    });

    // Limit coercion/bounds -> INVALID_INPUT
    for (const bad of [
      null,
      [],
      {},
      { limit: "10" },
      { limit: 1.5 },
      { limit: true },
      { limit: 0 },
      { limit: 51 },
      { limit: 10, extra: 1 },
      { limit: 10, protocol: "TM2" }
    ]) {
      expect(validateListMemosInput(bad, validator)).toEqual({
        ok: false,
        code: "INVALID_INPUT"
      });
    }

    // Valid visible ASCII cursors up to 512 chars
    expect(
      validateListMemosInput({ limit: 10, cursor: "a".repeat(512) }, validator).ok
    ).toBe(true);

    // Invalid cursors -> INVALID_CURSOR
    for (const badCursor of [
      "",
      "a".repeat(513),
      "has space",
      "has\nnewline",
      "trailing\n",
      "has\rcr",
      "ctrl\u0007bell",
      "non-ascii-\u00e9"
    ]) {
      expect(
        validateListMemosInput({ limit: 10, cursor: badCursor }, validator)
      ).toEqual({
        ok: false,
        code: "INVALID_CURSOR"
      });
    }
  });

  it("enforces get_memo_by_txid input precedence (INVALID_INPUT vs INVALID_TXID)", () => {
    expect(validateGetMemoByTxidInput({ txid: VALID_TXID }, validator).ok).toBe(true);

    expect(validateGetMemoByTxidInput({ txid: "A".repeat(64) }, validator)).toEqual({
      ok: false,
      code: "INVALID_TXID"
    });
    expect(validateGetMemoByTxidInput({ txid: "a".repeat(63) }, validator)).toEqual({
      ok: false,
      code: "INVALID_TXID"
    });
    expect(validateGetMemoByTxidInput({ txid: "a".repeat(65) }, validator)).toEqual({
      ok: false,
      code: "INVALID_TXID"
    });
    expect(
      validateGetMemoByTxidInput({ txid: VALID_TXID, extra: true }, validator)
    ).toEqual({
      ok: false,
      code: "INVALID_INPUT"
    });
    expect(validateGetMemoByTxidInput({ txid: 123 }, validator)).toEqual({
      ok: false,
      code: "INVALID_INPUT"
    });
  });

  it("enforces verify_memo_identity input precedence", () => {
    expect(
      validateVerifyMemoIdentityInput(
        { txid: VALID_TXID, expectedAlias: "xolosarmy.xec" },
        validator
      ).ok
    ).toBe(true);

    // Missing expectation -> INVALID_INPUT
    expect(
      validateVerifyMemoIdentityInput({ txid: VALID_TXID }, validator)
    ).toEqual({ ok: false, code: "INVALID_INPUT" });

    // Single pattern failures
    expect(
      validateVerifyMemoIdentityInput(
        { txid: "bad", expectedAlias: "xolosarmy.xec" },
        validator
      )
    ).toEqual({ ok: false, code: "INVALID_TXID" });

    expect(
      validateVerifyMemoIdentityInput(
        { txid: VALID_TXID, expectedAlias: "BAD_ALIAS" },
        validator
      )
    ).toEqual({ ok: false, code: "INVALID_ALIAS" });

    expect(
      validateVerifyMemoIdentityInput(
        { txid: VALID_TXID, expectedAddress: "bitcoin:not-ecash" },
        validator
      )
    ).toEqual({ ok: false, code: "INVALID_ADDRESS" });

    // Multiple simultaneous pattern failures -> INVALID_INPUT
    expect(
      validateVerifyMemoIdentityInput(
        { txid: "bad", expectedAlias: "BAD_ALIAS" },
        validator
      )
    ).toEqual({ ok: false, code: "INVALID_INPUT" });

    // Valid address passes syntactic check
    expect(
      validateVerifyMemoIdentityInput(
        { txid: VALID_TXID, expectedAddress: VALID_ADDRESS },
        validator
      ).ok
    ).toBe(true);
  });

  it("detects all forbidden derived social fields and secret keys", () => {
    for (const field of FORBIDDEN_DERIVED_SOCIAL_FIELDS) {
      const sample = { nested: { [field]: 1 } };
      expect(findForbiddenDerivedSocialFields(sample)).toEqual([`$.nested.${field}`]);
    }

    expect(
      findForbiddenSecretKeys({ meta: { INDEX_API_TOKEN: "redacted", privateKey: "00" } })
    ).toEqual(["$.meta.INDEX_API_TOKEN", "$.meta.privateKey"]);
  });

  it("rejects forbidden URI schemes in OTHER_DOCUMENTED regardless of casing and rejects RFC-0001 / 0x02 protocol versions", () => {
    const baseOutput = {
      contractVersion: "tm-mcp-0",
      tool: "list_memos",
      outcome: "success",
      limits: {
        maxItems: 50,
        maxCursorCharacters: 512,
        maxSerializedResponseBytes: 65536,
        silentTruncation: "FORBIDDEN"
      },
      authority: {
        read: true,
        write: false,
        sign: false,
        broadcast: false,
        cryptography: false,
        fetchRemoteContent: false,
        tmComm: false,
        memo2: false,
        queryChronik: false
      },
      notAsserted: {
        chainPresence: "NOT_ASSERTED",
        identityProof: "NOT_ASSERTED",
        dynamicAliasExistence: "NOT_ASSERTED",
        signature: "NOT_PERFORMED",
        cashAddrChecksum: "NOT_PERFORMED"
      },
      provenance: {
        source: "tonalli-memo-1.0-indexer-public-read-model",
        sourceAvailability: "AVAILABLE",
        readiness: "READY",
        registry: {
          schemaVersion: 1,
          network: "ecash-mainnet",
          dynamicAliasResolution: "NOT_AVAILABLE",
          authorizedAddressSet: "OTHER_DOCUMENTED",
          documentedRegistry: {
            reference: "docs/registry/official.json",
            sha256: "e".repeat(64),
            authorization: "ACTA-P-SU-2026"
          }
        },
        cryptographyPerformedByMcp: false
      },
      limit: 10,
      itemCount: 0,
      items: [],
      page: {
        order: "INDEXER_VERIFIED_FEED",
        selection: "INDEXER_VERIFIED_ACTIVE_ONLY",
        chainCompleteness: "NOT_ASSERTED",
        status: "EXHAUSTED",
        more: "EXHAUSTED",
        nextCursor: null
      },
      observationClass: "INDEX_PAGE"
    };

    expect(validator.validateOutput("list_memos", baseOutput).valid).toBe(true);

    for (const badRef of [
      "https://example.com/reg.json",
      "HTTPS://example.com/reg.json",
      "Http://example.com/reg.json",
      "ipfs://bafybeigdyrzt",
      "IPFS:bafybeigdyrzt",
      "ipns://example.org/reg"
    ]) {
      const invalidOutput = structuredClone(baseOutput);
      invalidOutput.provenance.registry.documentedRegistry.reference = badRef;
      expect(validator.validateOutput("list_memos", invalidOutput).valid).toBe(false);
    }

    // Reject protocolVersion 2 (RFC-0001 / 0x02) and reserved eventType "l"
    const invalidSocialOutput = {
      ...baseOutput,
      itemCount: 1,
      items: [
        {
          txid: VALID_TXID,
          chainStatus: "confirmed",
          blockHeight: 100,
          blockHash: VALID_TXID,
          protocol: "TM1",
          protocolVersion: 2,
          indexerStatus: "VERIFIED",
          eventType: "POST",
          profileCode: "xa",
          byteLength: 4,
          candidate: { protocol: "TM1", outputIndex: 0 },
          authorizingAddress: VALID_ADDRESS,
          authorizingInputIndex: 0,
          evaluationHeight: 100,
          tm1Authorship: null,
          attachment: null,
          untrustedPublicContent: {
            trust: "UNTRUSTED_CHAIN_DATA",
            instructionStatus: "NOT_INSTRUCTIONS",
            payload: "test",
            displayPayload: "test"
          }
        }
      ]
    };
    expect(validator.validateOutput("list_memos", invalidSocialOutput).valid).toBe(false);
  });
});
