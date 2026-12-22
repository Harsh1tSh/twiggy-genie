/**
 * pnpm smoke:mcp [baseUrl]
 * End-to-end check of a running server with the official MCP client over Streamable HTTP:
 * eval token → initialize → list tools → search → menu → add → preview → place → track,
 * plus the negative paths (no token, no confirmation, replay). Exits 1 on any failure.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { TOOL_NAMES } from "@twiggy/shared";

const base = (process.argv[2] ?? process.env.SMOKE_BASE_URL ?? "http://localhost:8787").replace(/\/$/, "");
let failures = 0;
const t0 = Date.now();

function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}

async function timed<T>(fn: () => Promise<T>): Promise<[T, number]> {
  const s = Date.now();
  const r = await fn();
  return [r, Date.now() - s];
}

type ToolResult = { isError?: boolean; structuredContent?: any; content?: { type: string; text?: string }[] };

async function main() {
  console.log(`Smoke test against ${base}`);
  const [health, healthMs] = await timed(() => fetch(`${base}/healthz`).then((r) => r.json() as Promise<{ ok: boolean; restaurants: number }>));
  check("GET /healthz", health.ok === true && health.restaurants === 120, `${healthMs} ms, ${health.restaurants} restaurants`);

  const [tok, tokMs] = await timed(() =>
    fetch(`${base}/api/eval/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 800 }),
    }).then((r) => r.json() as Promise<{ token: string }>),
  );
  check("POST /api/eval/token", typeof tok.token === "string" && tok.token.length > 20, `${tokMs} ms`);

  const noAuth = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  check("/mcp without token → 401 + WWW-Authenticate", noAuth.status === 401 && (noAuth.headers.get("www-authenticate") ?? "").startsWith("Bearer"));

  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${tok.token}` } },
  });
  const client = new Client({ name: "twiggy-smoke", version: "1.0.0" });
  const [, initMs] = await timed(() => client.connect(transport));
  check("initialize", true, `${initMs} ms`);

  const tools = await client.listTools();
  const names = tools.tools.map((t) => t.name).sort();
  check("tools/list has exactly the 8 contract tools", JSON.stringify(names) === JSON.stringify([...TOOL_NAMES].sort()), names.join(","));
  check("every tool has an output schema", tools.tools.every((t) => Boolean(t.outputSchema)));

  const call = async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as ToolResult;

  const [search, searchMs] = await timed(() => call("search_restaurants", { query: "dosa", limit: 3 }));
  const rest = search.structuredContent?.restaurants?.[0];
  check("search_restaurants", !search.isError && Boolean(rest), `${searchMs} ms, first: ${rest?.id}`);

  const menu = await call("get_menu", { restaurant_id: rest.id });
  const safeDish = menu.structuredContent?.dishes?.find((d: any) => d.safe_for_you);
  const blocked = menu.structuredContent?.dishes?.find((d: any) => !d.safe_for_you);
  check("get_menu", !menu.isError && Boolean(safeDish), `${menu.structuredContent?.safe_count} safe, ${menu.structuredContent?.blocked_count} blocked`);
  if (blocked) {
    const bad = await call("add_to_cart", { dish_id: blocked.id });
    check("add_to_cart refuses a blocked dish", bad.isError === true, bad.structuredContent?.error?.code);
  }

  const add = await call("add_to_cart", { dish_id: safeDish.id, quantity: 2 });
  check("add_to_cart", !add.isError && add.structuredContent?.cart?.items?.[0]?.quantity === 2);

  const noConf = await call("place_order", {});
  check("place_order without confirmation → CONFIRMATION_REQUIRED", noConf.structuredContent?.error?.code === "CONFIRMATION_REQUIRED");

  const preview = await call("preview_order");
  const cid = preview.structuredContent?.confirmation_id as string;
  check("preview_order", !preview.isError && typeof cid === "string", `total ₹${preview.structuredContent?.cart?.total_inr}, eta ${preview.structuredContent?.eta_minutes} min`);

  const placed = await call("place_order", { confirmation_id: cid, acknowledge_high_value: preview.structuredContent?.requires_high_value_ack === true });
  const order = placed.structuredContent?.order;
  check("place_order", !placed.isError && order?.status === "PLACED", order?.id);

  const replay = await call("place_order", { confirmation_id: cid });
  check("place_order replay is idempotent", replay.structuredContent?.order?.id === order?.id && replay.structuredContent?.idempotent_replay === true);

  const track = await call("track_order", { order_id: order.id });
  check("track_order", !track.isError && Boolean(track.structuredContent?.order?.status), track.structuredContent?.order?.status);

  await client.close();
  console.log(`\n${failures === 0 ? "ALL PASSED" : `${failures} FAILED`} in ${Date.now() - t0} ms`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e: unknown) => {
  console.error("FAIL  smoke test crashed:", e instanceof Error ? e.message : e);
  process.exit(1);
});
