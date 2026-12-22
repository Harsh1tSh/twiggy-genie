import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { ERROR_HTTP_STATUS, type ErrorBody } from "@twiggy/shared";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { streamSSE } from "hono/streaming";
import { createEvalUser, login, logout, resolveToken, signup, updateProfile } from "../auth/service";
import { addToCart, clearCart, removeCartItem, viewCart } from "../commerce/cart";
import { AppError, isAppError } from "../commerce/errors";
import { cancelOrder, getOrder, getOrderRow, listOrders, orderView, placeOrder, previewOrder } from "../commerce/orders";
import { toProfile, type UserRow } from "../commerce/profile";
import { getMenu, searchRestaurants } from "../commerce/restaurants";
import type { Services } from "../commerce/services";
import { logger } from "../logger";
import { buildMcpServer } from "../mcp/server";
import { RateLimiter, clientIp } from "./ratelimit";

type Vars = { Variables: { user: UserRow } };

export interface AppExtras {
  /** Mounted by the agent module (keeps this file free of LLM code). */
  mountAgent?: (app: Hono<Vars>, s: Services, auth: (c: Context) => Promise<UserRow>) => void;
}

const q = (c: Context, k: string) => c.req.query(k);
const qNum = (c: Context, k: string) => (q(c, k) !== undefined && q(c, k) !== "" ? Number(q(c, k)) : undefined);
const qBool = (c: Context, k: string) => (q(c, k) === undefined ? undefined : ["1", "true", "yes"].includes(q(c, k)!.toLowerCase()));
const qList = (c: Context, k: string) => (q(c, k) ? q(c, k)!.split(",").map((x) => x.trim()).filter(Boolean) : undefined);

export function createApp(s: Services, extras: AppExtras = {}) {
  const app = new Hono<Vars>();
  const origins = s.env.WEB_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean);
  const limits = {
    eval: new RateLimiter(s.env.EVAL_TOKEN_RATE_PER_MIN, 60_000),
    auth: new RateLimiter(20, 60_000),
    api: new RateLimiter(600, 60_000),
    mcp: new RateLimiter(600, 60_000),
    chat: new RateLimiter(30, 60_000),
  };

  app.use("*", secureHeaders({ crossOriginResourcePolicy: "cross-origin" }));
  app.use("*", async (c, next) => {
    const t0 = Date.now();
    await next();
    // Path only (no query string, no headers): tokens and PII never reach the logs.
    logger.info({ m: c.req.method, p: c.req.path, s: c.res.status, ms: Date.now() - t0 }, "req");
  });
  app.use("/api/*", cors({ origin: origins, allowHeaders: ["Content-Type", "Authorization"], allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"], maxAge: 600 }));
  // MCP uses bearer tokens, never cookies, so any origin may call it.
  app.use(
    "/mcp",
    cors({
      origin: "*",
      allowHeaders: ["Content-Type", "Authorization", "Mcp-Session-Id", "Mcp-Protocol-Version", "Last-Event-ID"],
      exposeHeaders: ["Mcp-Session-Id", "WWW-Authenticate"],
      allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
    }),
  );
  app.use("/api/*", bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json(errBody("INVALID_INPUT", "Request body too large.", "Send less than 64 KB."), 413) }));
  app.use("/mcp", bodyLimit({ maxSize: 256 * 1024, onError: (c) => c.json({ jsonrpc: "2.0", error: { code: -32600, message: "Body too large" }, id: null }, 413) }));

  app.onError((e, c) => {
    if (isAppError(e)) return c.json({ error: e.toBody() }, ERROR_HTTP_STATUS[e.code] as 400);
    logger.error({ err: e.message, p: c.req.path }, "unhandled");
    return c.json(errBody("INTERNAL", "Something went wrong on our side.", "Retry once."), 500);
  });
  app.notFound((c) => c.json(errBody("INVALID_INPUT", "Not found.", "Check the URL."), 404));

  const limit = (rl: RateLimiter, key: string) => {
    if (!rl.take(key)) throw new AppError("RATE_LIMITED", "Too many requests.", "Wait a minute and retry with backoff.");
  };
  const auth = async (c: Context): Promise<UserRow> => {
    const user = await resolveToken(s, c.req.header("Authorization"));
    if (!user) throw new AppError("UNAUTHORIZED", "Missing or invalid bearer token.", "Log in, or get a token from POST /api/eval/token.");
    limit(limits.api, user.id);
    return user;
  };
  const body = async (c: Context): Promise<unknown> => {
    try {
      return await c.req.json();
    } catch {
      return {};
    }
  };

  /* ---------------------------------------------------------------- health */
  app.get("/", (c) => c.json({ name: "twiggy", mcp: "/mcp", health: "/healthz" }));
  app.get("/healthz", async (c) => {
    const cat = await s.catalog.get();
    return c.json({ ok: true, restaurants: cat.restaurants.length, time: s.clock.now().toISOString() });
  });

  /* ---------------------------------------------------------------- auth */
  app.post("/api/eval/token", async (c) => {
    limit(limits.eval, clientIp(c));
    return c.json(await createEvalUser(s, await body(c)));
  });
  app.post("/api/auth/signup", async (c) => {
    limit(limits.auth, clientIp(c));
    return c.json(await signup(s, await body(c)));
  });
  app.post("/api/auth/login", async (c) => {
    limit(limits.auth, clientIp(c));
    return c.json(await login(s, await body(c)));
  });
  app.post("/api/auth/logout", async (c) => {
    const user = await auth(c);
    await logout(s, user, c.req.header("Authorization") ?? "");
    return c.json({ ok: true });
  });
  app.get("/api/me", async (c) => c.json({ profile: toProfile(await auth(c)) }));
  app.patch("/api/me", async (c) => c.json(await updateProfile(s, await auth(c), await body(c))));

  /* ---------------------------------------------------------------- catalog */
  app.get("/api/restaurants", async (c) => {
    const user = await auth(c);
    return c.json(
      await searchRestaurants(s, user, {
        query: q(c, "q") ?? q(c, "query"),
        cuisine: q(c, "cuisine"),
        city: q(c, "city"),
        veg_only: qBool(c, "veg_only"),
        jain_only: qBool(c, "jain_friendly") ?? qBool(c, "jain_only"),
        max_price: qNum(c, "max_price"),
        min_rating: qNum(c, "min_rating"),
        max_eta_minutes: qNum(c, "max_eta") ?? qNum(c, "max_eta_minutes"),
        spice_min: qNum(c, "spice_min"),
        spice_max: qNum(c, "spice_max"),
        exclude_allergens: qList(c, "exclude_allergens"),
        include_closed: qBool(c, "include_closed"),
        sort: q(c, "sort") as never,
        limit: qNum(c, "limit"),
      }),
    );
  });
  app.get("/api/restaurants/:id/menu", async (c) => {
    const user = await auth(c);
    return c.json(
      await getMenu(s, user, {
        restaurant_id: c.req.param("id"),
        query: q(c, "q"),
        veg_only: qBool(c, "veg_only"),
        spice_max: qNum(c, "spice_max"),
        max_price: qNum(c, "max_price"),
        exclude_allergens: qList(c, "exclude_allergens"),
        only_safe: qBool(c, "only_safe"),
      }),
    );
  });

  /* ---------------------------------------------------------------- cart */
  app.get("/api/cart", async (c) => c.json(await viewCart(s, await auth(c))));
  app.post("/api/cart/items", async (c) => {
    const user = await auth(c);
    const b = (await body(c)) as Record<string, unknown>;
    return c.json(
      await addToCart(s, user, {
        dish_id: String(b.dish_id ?? ""),
        restaurant_id: typeof b.restaurant_id === "string" ? b.restaurant_id : undefined,
        quantity: b.quantity as number | undefined,
        mode: b.mode === "set" ? "set" : "add",
        constraints: (b.constraints as never) ?? undefined,
      }),
    );
  });
  app.delete("/api/cart/items/:dishId", async (c) => c.json(await removeCartItem(s, await auth(c), c.req.param("dishId"))));
  app.delete("/api/cart", async (c) => c.json(await clearCart(s, await auth(c))));

  /* ---------------------------------------------------------------- orders */
  app.post("/api/orders/preview", async (c) => c.json(await previewOrder(s, await auth(c))));
  app.post("/api/orders", async (c) => {
    const user = await auth(c);
    const b = (await body(c)) as Record<string, unknown>;
    return c.json(
      await placeOrder(s, user, {
        confirmation_id: typeof b.confirmation_id === "string" ? b.confirmation_id : undefined,
        acknowledge_high_value: b.acknowledge_high_value === true,
      }),
    );
  });
  app.get("/api/orders", async (c) => c.json(await listOrders(s, await auth(c))));
  app.get("/api/orders/:id", async (c) => c.json(await getOrder(s, await auth(c), c.req.param("id"))));
  app.post("/api/orders/:id/cancel", async (c) => {
    const user = await auth(c);
    const b = (await body(c)) as Record<string, unknown>;
    return c.json(await cancelOrder(s, user, c.req.param("id"), typeof b.reason === "string" ? b.reason : undefined));
  });
  /** SSE: pushes the order whenever its status changes, until a terminal state. Auth by header (fetch streaming). */
  app.get("/api/orders/:id/events", async (c) => {
    const user = await auth(c);
    const id = c.req.param("id");
    const first = await getOrderRow(s.db, user.id, id);
    if (!first) throw new AppError("ORDER_NOT_FOUND", `No order "${id}" for this user.`, "Use an order id from GET /api/orders.");
    return streamSSE(c, async (stream) => {
      let last = "";
      let aborted = false;
      stream.onAbort(() => {
        aborted = true;
      });
      for (let i = 0; i < 1800 && !aborted; i++) {
        const row = await getOrderRow(s.db, user.id, id);
        if (!row) break;
        const view = await orderView(s, row);
        if (view.status !== last) {
          last = view.status;
          await stream.writeSSE({ event: "status", id: `${id}:${view.status}`, data: JSON.stringify({ order: view }) });
        } else if (i % 15 === 0) await stream.writeSSE({ event: "ping", data: "{}" });
        if (view.status === "DELIVERED" || view.status === "CANCELLED") break;
        await stream.sleep(1000);
      }
    });
  });

  /* ---------------------------------------------------------------- MCP */
  app.all("/mcp", async (c) => {
    const user = await resolveToken(s, c.req.header("Authorization"));
    if (!user) {
      const hasToken = Boolean(c.req.header("Authorization"));
      c.header(
        "WWW-Authenticate",
        hasToken
          ? 'Bearer realm="twiggy", error="invalid_token", error_description="The bearer token is invalid or expired. Get one from POST /api/eval/token."'
          : 'Bearer realm="twiggy", error_description="Send Authorization: Bearer <token>. Get one from POST /api/eval/token."',
      );
      return c.json({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized: missing or invalid bearer token" }, id: null }, 401);
    }
    if (!limits.mcp.take(user.id))
      return c.json({ jsonrpc: "2.0", error: { code: -32000, message: "Rate limited; retry with backoff" }, id: null }, 429);
    if (c.req.method !== "POST")
      return c.json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed (stateless server: use POST)" }, id: null }, 405, { Allow: "POST" });

    // Stateless: a fresh server and transport per request. Nothing is shared between users.
    const server = buildMcpServer(s, user);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    try {
      return await transport.handleRequest(c.req.raw, { authInfo: { token: "redacted", clientId: user.id, scopes: [] } });
    } finally {
      void transport.close();
      void server.close();
    }
  });

  extras.mountAgent?.(app, s, auth);
  return app;
}

export function errBody(code: ErrorBody["code"], message: string, hint: string) {
  return { error: { code, message, hint } };
}

