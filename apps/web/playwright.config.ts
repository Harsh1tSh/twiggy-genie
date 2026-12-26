import { defineConfig } from "@playwright/test";

/**
 * Local: starts an in-memory server (rules brain, no keys) and the built web app.
 * Deployed: set E2E_BASE_URL to the live web URL; nothing is started. Every test runs in a fresh
 * browser context, which is equivalent to a private window.
 */
const live = process.env.E2E_BASE_URL;
export default defineConfig({
  testDir: "e2e",
  timeout: 90_000,
  expect: { timeout: live ? 60_000 : 15_000 },
  retries: 0,
  reporter: "list",
  use: { baseURL: live ?? "http://localhost:5173", channel: process.env.E2E_CHANNEL || undefined, trace: "retain-on-failure" },
  webServer: live
    ? undefined
    : [
        {
          command: "pnpm --filter @twiggy/server exec tsx src/index.ts",
          url: "http://localhost:8787/healthz",
          timeout: 60_000,
          env: { PGLITE_DIR: "memory://", DATABASE_URL: "", LOG_LEVEL: "warn", SIM_SPEED: "600", SIM_ACCEPT_SECONDS: "3", SIM_START_PREP_SECONDS: "3", GENIE_MODELS: "" },
        },
        { command: "pnpm build && pnpm preview", url: "http://localhost:5173", timeout: 60_000 },
      ],
});
