/**
 * Interop with the official MCP SDK client (which validates structuredContent against each
 * tool's outputSchema, including on errors). Routed in-process through the Hono app.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findDish, makeTestCtx, type TestCtx } from "../helpers";

let t: TestCtx;
let client: Client;
beforeAll(async () => {
  t = await makeTestCtx();
  const token = await t.evalToken({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 600 });
  const transport = new StreamableHTTPClientTransport(new URL("http://test.local/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
    fetch: (url, init) => Promise.resolve(t.app.request(new URL(String(url)).pathname, init as RequestInit)),
  });
  client = new Client({ name: "sdk-interop-test", version: "1" });
  await client.connect(transport);
}, 120_000);
afterAll(async () => {
  await client.close();
  await t.handle.close();
});

const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args }) as Promise<any>;

describe("official SDK client", () => {
  it("receives typed errors without schema-validation failures", async () => {
    const { dish } = await findDish(t.s, (d) => d.name.startsWith("Bhel Puri"), (r) => r.city === "Bengaluru" && r.isOpen);
    const res = await call("add_to_cart", { dish_id: dish.id });
    expect(res.isError).toBe(true);
    expect(res.structuredContent.error.code).toBe("ALLERGEN_CONFLICT");
    const noConf = await call("place_order", {});
    expect(noConf.structuredContent.error.code).toBe("CONFIRMATION_REQUIRED");
    const missing = await call("get_menu", { restaurant_id: "R999" });
    expect(missing.structuredContent.error.code).toBe("RESTAURANT_NOT_FOUND");
  });

  it("completes search → add → preview → place → track", async () => {
    const s = await call("search_restaurants", { query: "dosa", limit: 1 });
    const dish = s.structuredContent.restaurants[0].top_safe_dishes[0];
    expect((await call("add_to_cart", { dish_id: dish.id })).isError).toBeFalsy();
    const p = await call("preview_order");
    const o = await call("place_order", { confirmation_id: p.structuredContent.confirmation_id });
    expect(o.structuredContent.order.status).toBe("PLACED");
    expect((await call("track_order")).structuredContent.order.id).toBe(o.structuredContent.order.id);
  });
});
