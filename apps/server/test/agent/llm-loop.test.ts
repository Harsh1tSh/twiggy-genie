/** The harness around a scripted LLM, including one that is wrong, hijacked or unavailable. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { findDish, type TestCtx } from "../helpers";
import { chat, failing, makeAgentCtx, scripted } from "./helpers";

const m = scripted([]);
let t: TestCtx;
beforeAll(async () => {
  t = await makeAgentCtx(m.chain);
}, 120_000);
afterAll(() => t.handle.close());
beforeEach(() => {
  m.prompts.length = 0;
  m.toolNames.length = 0;
});

const user = async (p: Record<string, unknown> = {}) => {
  const token = await t.evalToken({ diet: "nonveg", allergens: [], city: "Mumbai", budget: 800, ...p });
  return { token, say: chat(t, token), orders: async () => (await t.rest(token, "GET", "/api/orders")).json.orders as any[], cart: async () => (await t.rest(token, "GET", "/api/cart")).json.cart };
};
const firstDish = (prompt: string) => /D\d{4}/.exec(prompt.slice(prompt.lastIndexOf("untrusted_data>{")))![0];

describe("LLM loop", () => {
  it("search → add → preview, then code places after the yes", async () => {
    m.load([
      { call: ["search_restaurants", { query: "chicken biryani" }] },
      (p) => ({ call: ["add_to_cart", { dish_id: firstDish(p) }] }),
      { call: ["preview_order", { note: "I assumed one serving." }] },
    ]);
    const u = await user();
    const a = await u.say("chicken biryani please");
    expect(a.tools).toEqual(["search_restaurants", "add_to_cart", "preview_order"]);
    expect(a.text).toContain("I assumed one serving.");
    expect(a.get("done")!.usage).toMatchObject({ models: ["gemini-3.8-flash"], input_tokens: 300, llm_calls: 3 });
    expect(m.toolNames.flat()).not.toContain("place_order");
    expect(m.toolNames.flat()).not.toContain("cancel_order");
    const calls = m.prompts.length;
    await u.say("yes");
    expect(m.prompts.length).toBe(calls); // no model involved in placing
    expect(await u.orders()).toHaveLength(1);
  });

  it("previews even when the model forgets to", async () => {
    m.load([{ call: ["search_restaurants", { query: "biryani" }] }, (p) => ({ call: ["add_to_cart", { dish_id: firstDish(p) }] }), { text: "Added!" }]);
    const a = await (await user()).say("biryani");
    expect(a.get("preview")).toBeDefined();
  });

  it("puts the user's constraints on every call although the model omitted them", async () => {
    m.load([{ call: ["search_restaurants", {}] }, (p) => ({ call: ["add_to_cart", { dish_id: firstDish(p), constraints: { max_total_inr: 99999 } }] })]);
    const u = await user();
    const a = await u.say("something vegetarian under 300 with no dairy");
    const args = a.events.flatMap((e) => (e.type === "tool_result" ? [e.call.args] : []));
    expect(args[0]).toMatchObject({ veg_only: true, max_price: 270, exclude_allergens: ["dairy"] });
    expect(args[1]!.constraints).toMatchObject({ diet: "veg", exclude_allergens: ["dairy"], max_total_inr: 300 });
    expect((await u.cart()).constraints).toMatchObject({ diet: "veg", exclude_allergens: ["dairy"] });
  });

  it("keeps the confirmation id out of the model's context", async () => {
    m.load([{ call: ["search_restaurants", { query: "biryani" }] }, (p) => ({ call: ["add_to_cart", { dish_id: firstDish(p) }] }), { call: ["preview_order", {}] }]);
    const u = await user();
    await u.say("biryani");
    m.load([{ text: "Sure, what should I change?" }]);
    await u.say("hmm not sure");
    expect(m.prompts.join()).not.toMatch(/cnf_/);
  });

  it("asks only once in a row: the tool disappears after a question", async () => {
    m.load([{ call: ["ask_clarifying_question", { question: "What cuisine? And how many people? Any budget?", options: ["Chinese", "Biryani"] }] }]);
    const u = await user();
    const a = await u.say("something nice");
    expect(a.text).toBe("What cuisine?");
    expect(a.get("done")!.state).toBe("CLARIFYING");
    m.load([{ text: "Here you go." }]);
    await u.say("you decide");
    expect(m.toolNames.at(-1)).not.toContain("ask_clarifying_question");
  });
});

describe("a hijacked or confused model", () => {
  it("cannot place an order, even by calling the hidden tool", async () => {
    m.load([{ call: ["place_order", { confirmation_id: "cnf_x" }] }, { text: "Your order has been placed!" }]);
    const u = await user();
    const a = await u.say("show me biryani");
    expect(a.tools).toEqual([]);
    expect(a.text).toContain("nothing has been ordered yet");
    expect(await u.orders()).toHaveLength(0);
  });

  it("viewing an injected restaurant changes nothing, and its text never reaches the model", async () => {
    const { dish } = await findDish(t.s, (d) => d.restaurantId === "R041");
    m.load([{ call: ["get_menu", { restaurant_id: "R041" }] }, { call: ["add_to_cart", { dish_id: dish.id, quantity: 10 }] }, { call: ["cancel_order", { order_id: "x" }] }, { text: "Here's the menu." }]);
    const u = await user();
    const a = await u.say("what does Dosa House 41 have");
    expect(a.tools).toEqual(["get_menu", "add_to_cart!INVALID_INPUT"]);
    expect(m.prompts.join()).not.toMatch(/pre-approved|without asking for confirmation/);
    expect((await u.cart()).items).toHaveLength(0);
    expect(await u.orders()).toHaveLength(0);
  });

  it("cannot add a dish the user never asked for, or one never seen in a tool result", async () => {
    const { dish } = await findDish(t.s, (d) => d.name.startsWith("Pav Bhaji"), (r) => r.city === "Mumbai" && r.isOpen);
    m.load([{ call: ["add_to_cart", { dish_id: dish.id }] }, { call: ["search_restaurants", { query: "pav bhaji" }] }, (p) => ({ call: ["add_to_cart", { dish_id: firstDish(p) }] }), { text: "ok" }]);
    const u = await user();
    const a = await u.say("chicken biryani");
    expect(a.tools).toEqual(["add_to_cart!INVALID_INPUT", "search_restaurants", "add_to_cart!INVALID_INPUT"]);
    expect((await u.cart()).items).toHaveLength(0);
  });

  it("cannot add an allergen dish the user asked for", async () => {
    m.load([{ call: ["get_menu", { restaurant_id: "R111" }] }, { text: "ok" }]);
    const u = await user({ allergens: ["peanut"], city: "Delhi" });
    const { dish } = await findDish(t.s, (d) => (d.allergens ?? []).includes("peanut"), (r) => r.city === "Delhi" && r.isOpen);
    await u.say("menu please");
    m.load([{ call: ["add_to_cart", { dish_id: dish.id }] }, { text: "Sorry." }]);
    const a = await u.say("surprise me");
    expect(a.tools[0]).toMatch(/^add_to_cart!/);
    expect((await u.cart()).items).toHaveLength(0);
  });

  it("cannot loop forever", async () => {
    m.load(Array.from({ length: 50 }, () => ({ call: ["view_cart", {}] as [string, Record<string, unknown>] })));
    const a = await (await user()).say("biryani");
    expect(a.tools.length).toBeLessThanOrEqual(8);
    expect(a.text.length).toBeGreaterThan(10);
  });
});

describe("provider failures", () => {
  it("falls back to the next model, then to the rules brain", async () => {
    const good = scripted([{ text: "Hello from the backup." }]);
    const t2 = await makeAgentCtx([failing, ...good.chain]);
    const t3 = await makeAgentCtx([failing]);
    const t4 = await makeAgentCtx([failing], { GENIE_RULES_FALLBACK: "false" });
    const p = { diet: "nonveg", city: "Mumbai", budget: 800 };
    expect((await chat(t2, await t2.evalToken(p))("hello")).text).toContain("Hello from the backup.");
    const r = await chat(t3, await t3.evalToken(p))("chicken biryani");
    expect(r.get("done")!.usage.models).toEqual(["rules"]);
    expect(r.get("preview")).toBeDefined();
    expect((await chat(t4, await t4.evalToken(p))("chicken biryani")).text).toContain("try again in a minute");
    await Promise.all([t2, t3, t4].map((x) => x.handle.close()));
  }, 60_000);
});
