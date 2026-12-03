import { createInterface, type Interface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { ReadOnlyMcpServer } from "./server.js";

export interface StdioMcpTransportOptions {
  readonly server: ReadOnlyMcpServer;
  readonly input?: Readable;
  readonly output?: Writable;
  readonly stderr?: Writable;
}

/**
 * Newline-delimited JSON-RPC 2.0 stdio transport decoupled from domain logic.
 * stdout carries strictly MCP JSON-RPC responses; operational diagnostics go
 * exclusively to stderr.
 */
export class StdioMcpTransport {
  private readonly server: ReadOnlyMcpServer;
  private readonly input: Readable;
  private readonly output: Writable;
  private readonly stderr: Writable | undefined;
  private rl: Interface | null = null;
  private processingQueue: Promise<void> = Promise.resolve();

  constructor(options: StdioMcpTransportOptions) {
    this.server = options.server;
    this.input = options.input ?? process.stdin;
    this.output = options.output ?? process.stdout;
    this.stderr = options.stderr;
  }

  public start(): void {
    if (this.rl !== null) {
      return;
    }

    this.rl = createInterface({
      input: this.input,
      crlfDelay: Infinity
    });

    this.rl.on("line", (rawLine: string) => {
      const trimmed = rawLine.trim();
      if (trimmed.length === 0) {
        return;
      }
      this.processingQueue = this.processingQueue
        .then(async () => {
          const response = await this.server.handleRawJsonLine(trimmed);
          if (response !== null) {
            this.output.write(`${JSON.stringify(response)}\n`);
          }
        })
        .catch((err: unknown) => {
          if (this.stderr) {
            const msg = err instanceof Error ? err.message : String(err);
            this.stderr.write(`[tonalli-memo-mcp] transport error: ${msg}\n`);
          }
        });
    });
  }

  public async flush(): Promise<void> {
    await this.processingQueue;
  }

  public async close(): Promise<void> {
    if (this.rl !== null) {
      this.rl.close();
      this.rl = null;
    }
    await this.processingQueue;
  }
}
