import { serve } from "@hono/node-server";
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
const app = createApp(services);

const server = serve({ fetch: app.fetch, port: env.PORT }, (info) =>
  logger.info({ port: info.port, db: handle.kind, bootMs: Date.now() - t0 }, "twiggy server listening"),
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
