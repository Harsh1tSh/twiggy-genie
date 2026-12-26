import { serve } from "@hono/node-server";
import { buildChain } from "./agent/llm";
import { agentRoutes } from "./agent/routes";
import { bootstrap } from "./bootstrap";
import { tickOrders } from "./commerce/orders";
import { loadEnv } from "./config";
import { loadDotEnv } from "./env-file";
import { createApp } from "./http/app";
import { logger } from "./logger";

loadDotEnv();
const env = loadEnv();
const t0 = Date.now();
const { services, handle } = await bootstrap(env);
const chain = buildChain(env);
if (!chain.length) logger.warn("no LLM key set: Genie runs on the rules-only brain");
const app = createApp(services, { mountAgent: agentRoutes({ chain, mcpUrl: env.GENIE_MCP_URL || `http://127.0.0.1:${env.PORT}/mcp` }) });

const server = serve({ fetch: app.fetch, port: env.PORT }, (info) =>
  logger.info({ port: info.port, db: handle.kind, models: chain.map((m) => m.id), bootMs: Date.now() - t0 }, "twiggy server listening"),
);

// Background tick: writes order_events and preference memory. Status itself never depends on it.
const tick = setInterval(() => {
  tickOrders(services).catch((e: unknown) => logger.warn({ err: e instanceof Error ? e.message : String(e) }, "tick failed"));
}, 3000);

const shutdown = async () => {
  clearInterval(tick);
  server.close();
  await handle.close();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
