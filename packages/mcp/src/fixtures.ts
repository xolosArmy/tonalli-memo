import type {
  MemoListItem,
  ProtocolName,
  ReadOnlyMemoSource,
  RegistrySnapshot,
  SourceGetByTxidResult,
  SourceListResult,
  SourceMemoRecord
} from "./types.js";

export interface InMemoryReadOnlyMemoSourceOptions {
  readonly ready?: boolean;
  readonly unavailable?: boolean;
  readonly supportsContinuation?: boolean;
  readonly queryCompleted?: boolean;
  readonly registry?: RegistrySnapshot;
  readonly feedItems?: readonly MemoListItem[];
  readonly recordsByTxid?: ReadonlyMap<string, SourceMemoRecord>;
}

export const EMPTY_REFERENCE_REGISTRY: RegistrySnapshot = Object.freeze({
  schemaVersion: 1,
  network: "ecash-mainnet",
  authorizedAddressSet: "EMPTY_AT_REFERENCE_SHA",
  authorizedAddressesByProfile: Object.freeze({
    xa: Object.freeze([]),
    ty: Object.freeze([]),
    tw: Object.freeze([]),
    em: Object.freeze([])
  })
});

interface CursorState {
  readonly offset: number;
  readonly protocol: ProtocolName | undefined;
}

/**
 * Deterministic 100% offline in-memory read-only source for tests and local
 * MCP verification. Performs zero network I/O, zero SQLite access, and zero
 * cryptographic operations.
 */
export class InMemoryReadOnlyMemoSource implements ReadOnlyMemoSource {
  private readonly ready: boolean;
  private readonly unavailable: boolean;
  private readonly supportsContinuation: boolean;
  private readonly queryCompleted: boolean;
  private readonly registry: RegistrySnapshot;
  private readonly feedItems: readonly MemoListItem[];
  private readonly recordsByTxid: ReadonlyMap<string, SourceMemoRecord>;
  private readonly issuedCursors = new Map<string, CursorState>();

  constructor(options: InMemoryReadOnlyMemoSourceOptions = {}) {
    this.ready = options.ready ?? true;
    this.unavailable = options.unavailable ?? false;
    this.supportsContinuation = options.supportsContinuation ?? true;
    this.queryCompleted = options.queryCompleted ?? true;
    this.registry = options.registry ?? EMPTY_REFERENCE_REGISTRY;
    this.feedItems = options.feedItems ?? [];
    this.recordsByTxid = options.recordsByTxid ?? new Map<string, SourceMemoRecord>();
  }

  public isReady(): boolean {
    if (this.unavailable) {
      throw new Error("Indexer source is unavailable.");
    }
    return this.ready;
  }

  public getRegistrySnapshot(): RegistrySnapshot {
    return this.registry;
  }

  public listMemos(params: {
    readonly limit: number;
    readonly cursor?: string;
    readonly protocol?: ProtocolName;
  }): SourceListResult {
    if (this.unavailable) {
      return { status: "UNAVAILABLE" };
    }

    let offset = 0;
    if (params.cursor !== undefined) {
      if (!this.supportsContinuation) {
        return { status: "INVALID_CURSOR" };
      }
      const state = this.issuedCursors.get(params.cursor);
      if (!state || state.protocol !== params.protocol) {
        return { status: "INVALID_CURSOR" };
      }
      offset = state.offset;
    }

    const filtered =
      params.protocol !== undefined
        ? this.feedItems.filter((item) => item.protocol === params.protocol)
        : this.feedItems;

    const pageItems = filtered.slice(offset, offset + params.limit);
    const nextOffset = offset + pageItems.length;
    const hasMore = nextOffset < filtered.length;

    let nextCursor: string | null = null;
    if (this.supportsContinuation && hasMore) {
      const protocolTag = params.protocol ?? "ALL";
      nextCursor = `tm0p:${protocolTag}:${nextOffset}`;
      this.issuedCursors.set(nextCursor, {
        offset: nextOffset,
        protocol: params.protocol
      });
    }

    return {
      status: "OK",
      items: pageItems,
      supportsContinuation: this.supportsContinuation,
      queryCompleted: this.queryCompleted && !hasMore,
      nextCursor
    };
  }

  public getMemoByTxid(txid: string): SourceGetByTxidResult {
    if (this.unavailable) {
      return { status: "UNAVAILABLE" };
    }
    const record = this.recordsByTxid.get(txid);
    if (!record) {
      return { status: "ABSENT" };
    }
    return {
      status: "PRESENT",
      record
    };
  }
}
