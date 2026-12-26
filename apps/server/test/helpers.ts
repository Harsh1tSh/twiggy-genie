import { ManualClock } from "../src/clock";
import { Catalog, type DishRow, type RestaurantRow } from "../src/commerce/catalog";
import type { Services } from "../src/commerce/services";
import { loadEnv } from "../src/config";
import { createDb, type DbHandle } from "../src/db/client";
import { seed } from "../src/db/seed";
import { type AppExtras, createApp } from "../src/http/app";

/** Noon IST, a weekday: every 10:00-23:00 restaurant is inside its hours. */
export const NOON_IST = "2026-12-22T12:00:00+05:30";

export interface TestCtx {
  app: ReturnType<typeof createApp>;
  s: Services;
  clock: ManualClock;
  handle: DbHandle;
  evalToken(profile?: Record<string, unknown>): Promise<string>;
  rest(token: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; json: any }>;
  mcp(token: string | null, method: string, params?: Record<string, unknown>): Promise<{ status: number; json: any; headers: Headers }>;
  tool(token: string, name: string, args?: Record<string, unknown>): Promise<any>;
}

let rpcId = 1;

export async function makeTestCtx(envOverrides: Record<string, string> = {}, extras: AppExtras = {}): Promise<TestCtx> {
  const handle = await createDb({ pgliteDir: "memory://" });
  await handle.migrate();
  await seed(handle.db);
  const clock = new ManualClock(NOON_IST);
  const env = loadEnv({
    NODE_ENV: "test",
    ENFORCE_OPEN_HOURS: "true",
    CATALOG_CACHE_SECONDS: "3600",
    SIM_SPEED: "30",
    SIM_ACCEPT_SECONDS: "20",
    SIM_START_PREP_SECONDS: "20",
    EVAL_TOKEN_RATE_PER_MIN: "100000",
    WEB_ORIGINS: "http://localhost:5173",
    ...envOverrides,
  });
  const s: Services = { db: handle.db, clock, env, catalog: new Catalog(handle.db, 3600_000) };
  const app = createApp(s, extras);

  const rest: TestCtx["rest"] = async (token, method, path, body) => {
    const res = await app.request(path, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };

  const mcp: TestCtx["mcp"] = async (token, method, params = {}) => {
    const res = await app.request("/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method, params }),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null, headers: res.headers };
  };

  const tool: TestCtx["tool"] = async (token, name, args = {}) => {
    const r = await mcp(token, "tools/call", { name, arguments: args });
    if (r.status !== 200) throw new Error(`HTTP ${r.status}: ${JSON.stringify(r.json)}`);
    if (r.json.error) throw new Error(`JSON-RPC error: ${JSON.stringify(r.json.error)}`);
    return r.json.result;
  };

  const evalToken: TestCtx["evalToken"] = async (profile = { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 }) => {
    const r = await rest(null, "POST", "/api/eval/token", profile);
    if (r.status !== 200) throw new Error(`eval token failed: ${JSON.stringify(r.json)}`);
    return r.json.token as string;
  };

  return { app, s, clock, handle, evalToken, rest, mcp, tool };
}

/** First dish in a restaurant matching a predicate on the raw catalog. */
export async function findDish(s: Services, pred: (d: DishRow) => boolean, restaurantPred?: (r: RestaurantRow) => boolean) {
  const cat = await s.catalog.get();
  for (const r of cat.restaurants) {
    if (restaurantPred && !restaurantPred(r)) continue;
    for (const d of cat.dishesByRestaurant.get(r.id) ?? []) if (pred(d)) return { dish: d, restaurant: r };
  }
  throw new Error("no matching dish");
}
