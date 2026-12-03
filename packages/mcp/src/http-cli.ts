import { loadMcpHttpConfigFromEnv, startMcpHttpServer } from "./http.js";
import { IndexerHttpReadOnlyMemoSource } from "./indexer-source.js";
import { ReadOnlyMcpServer } from "./server.js";

async function main(): Promise<void> {
  const config = loadMcpHttpConfigFromEnv(process.env);
  const source = new IndexerHttpReadOnlyMemoSource({
    baseUrl: config.indexerBaseUrl,
    timeoutMs: config.indexerTimeoutMs
  });
  const server = new ReadOnlyMcpServer({ source });
  const running = await startMcpHttpServer({
    server,
    host: config.host,
    port: config.port,
    path: config.path,
    maxRequestBodyBytes: config.maxRequestBodyBytes,
    allowedOrigins: config.allowedOrigins
  });

  process.stderr.write(
    `[tonalli-memo-mcp] read-only Streamable HTTP server listening on ${running.url}\n`
  );

  const shutdown = async (): Promise<void> => {
    await running.close();
    process.exit(0);
  };
  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });
}

void main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`[tonalli-memo-mcp] startup failed: ${msg}\n`);
  process.exit(1);
});
