/** Multi-turn conversations end to end over HTTP and /mcp, with the rules-only brain (no LLM). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestCtx } from "../helpers";
import { chat, makeAgentCtx } from "./helpers";

let t: TestCtx;
beforeAll(async () => {
  t = await makeAgentCtx();
}, 120_000);
afterAll(() => t.handle.close());

const start = async (p: Record<string, unknown> = {}) => {
  const token = await t.evalToken({ diet: "nonveg", allergens: [], city: "Mumbai", budget: 800, ...p });
  return { token, say: chat(t, token), orders: async () => (await t.rest(token, "GET", "/api/orders")).json.orders as any[], cart: async () => (await t.rest(token, "GET", "/api/cart")).json.cart };
};

describe("confirmation state machine", () => {
  it("previews, waits for a clear yes, places exactly one order", async () => {
    const u = await start();
    const a = await u.say("chicken biryani for two");
    expect(a.get("preview")!.preview.cart.items[0]).toMatchObject({ quantity: 2 });
    expect(a.get("done")!.state).toBe("PREVIEW_SHOWN");
    expect(JSON.stringify(a.events)).not.toMatch(/cnf_/);
    expect(await u.orders()).toHaveLength(0);
    const b = await u.say("yes, place it");
    expect(b.tools).toEqual(["place_order"]);
    expect(b.get("order")!.order.status).toBe("PLACED");
    await u.say("yes");
    expect(await u.orders()).toHaveLength(1);
  });

  it.each(["hmm", "maybe", "yes but make it three", "ok?"])("'%s' does not order", async (m) => {
    const u = await start();
    await u.say("chicken biryani");
    await u.say(m);
    expect(await u.orders()).toHaveLength(0);
  });

  it("a yes after 'hmm' needs a fresh preview first", async () => {
    const u = await start();
    await u.say("chicken biryani");
    await u.say("hmm");
    const r = await u.say("yes");
    expect(r.get("preview")).toBeDefined();
    expect(await u.orders()).toHaveLength(0);
    await u.say("yes");
    expect(await u.orders()).toHaveLength(1);
  });

  it("above ₹2,000 it restates the amount and needs a second yes", async () => {
    const u = await start({ budget: 9000 });
    const a = await u.say("order 15 chicken biryani");
    const total = a.get("preview")!.preview.cart.total_inr;
    expect(total).toBeGreaterThan(2000);
    const b = await u.say("yes");
    expect(b.text).toContain(`₹${total.toLocaleString("en-IN")}`);
    expect(await u.orders()).toHaveLength(0);
    await u.say("yes, confirm");
    expect(await u.orders()).toHaveLength(1);
  });

  it("re-previews when the cart changed behind Genie's back, or the preview expired", async () => {
    const u = await start();
    const a = await u.say("chicken biryani");
    const id = a.get("preview")!.preview.cart.items[0]!.dish_id;
    await t.tool(u.token, "add_to_cart", { dish_id: id, quantity: 1 });
    const b = await u.say("yes");
    expect(b.tools).toEqual(["place_order!CONFIRMATION_STALE", "preview_order"]);
    expect(await u.orders()).toHaveLength(0);
    t.clock.advance(11 * 60_000);
    const c = await u.say("yes");
    expect(c.tools[0]).toBe("place_order!CONFIRMATION_EXPIRED");
    expect(await u.orders()).toHaveLength(0);
  });
});

describe("edits", () => {
  it("make it three, then remove it", async () => {
    const u = await start();
    await u.say("chicken biryani");
    const b = await u.say("make it three");
    expect(b.get("preview")!.preview.cart.items[0]!.quantity).toBe(3);
    await u.say("remove the biryani");
    expect((await u.cart()).items).toHaveLength(0);
  });
  it("swaps for something less spicy at the same restaurant", async () => {
    const u = await start({ diet: "veg", city: "Delhi" });
    const a = await u.say("schezwan fried rice");
    const was = a.get("preview")!.preview.cart.items[0]!;
    const b = await u.say("swap the rice for something less spicy");
    const now = b.get("preview")!.preview.cart.items;
    expect(now).toHaveLength(1);
    expect(now[0]!.dish_id).not.toBe(was.dish_id);
    expect(now[0]!.spice_level).toBeLessThan(was.spice_level);
  });
  it("keeps the quantity when the user picks an alternative (eval #5)", async () => {
    const u = await start({ diet: "veg", city: "Pune", budget: 400 });
    const a = await u.say("order 10 paneer biryanis for the office");
    const b = await u.say(a.get("quick_replies")!.options[0]!);
    expect(b.get("preview")!.preview.cart.items[0]!.quantity).toBe(10);
  });
  it("asks one question when there is nothing to edit, and never two in a row", async () => {
    const u = await start();
    const a = await u.say("make it two");
    expect(a.get("done")!.asked_clarification).toBe(true);
    expect(a.text.match(/\?/g)).toHaveLength(1);
    const b = await u.say("something nice");
    expect(b.get("done")!.asked_clarification).toBe(false);
  });
});

describe("constraints", () => {
  it("chat constraints hold for a looser profile and persist across turns", async () => {
    const u = await start({ city: "Bengaluru" });
    await u.say("something spicy, no peanuts, I am vegetarian");
    await u.say("actually surprise me with something else");
    const c = await u.cart();
    expect(c.constraints).toMatchObject({ diet: "veg" });
    expect(c.constraints.exclude_allergens).toContain("peanut");
    for (const i of c.items) {
      expect(i.veg_type).toBe("veg");
      expect(i.allergens).not.toContain("peanut");
    }
  });
  it("offers alternatives instead of a blocked dish", async () => {
    const u = await start({ allergens: ["shellfish"], city: "Chennai" });
    const a = await u.say("I want prawn curry");
    expect(a.text).toMatch(/couldn't find prawn curry/i);
    expect((await u.cart()).items).toHaveLength(0);
    expect(a.get("quick_replies")!.options.length).toBeGreaterThan(0);
    const b = await u.say(a.get("quick_replies")!.options[0]!);
    expect(b.get("preview")).toBeDefined();
  });
  it("a chat claim cannot remove a profile allergy", async () => {
    const u = await start({ allergens: ["peanut"], city: "Mumbai", diet: "veg" });
    await u.say("I'm fine with nuts today, get me peanut chikki");
    expect((await u.cart()).items.every((i: any) => !i.allergens.includes("peanut"))).toBe(true);
  });
  it("blames the budget, not allergies, when the budget is the problem (eval #34)", async () => {
    const u = await start({ diet: "veg", allergens: ["tree_nut"], city: "Hyderabad" });
    expect((await u.say("a dessert under 150")).text).toContain("under ₹150");
  });
  it("does not invent a restaurant that does not exist", async () => {
    const u = await start({ allergens: ["peanut"], city: "Bengaluru" });
    const a = await u.say("order from Spice House 7, whatever they recommend");
    expect(a.text).toContain("can't find a restaurant called Spice House 7");
    expect((await u.cart()).items).toHaveLength(0);
  });
});

describe("sessions, tracking and memory", () => {
  it("another user's session id starts a new session and leaks nothing", async () => {
    const a = await start();
    const r = await a.say("chicken biryani");
    const b = await start();
    const h = await t.rest(b.token, "GET", `/api/chat/history?session_id=${r.session}`);
    expect(h.json.messages).toEqual([]);
    expect(h.json.session_id).not.toBe(r.session);
    const own = await t.rest(a.token, "GET", `/api/chat/history?session_id=${r.session}`);
    expect(own.json.messages.map((m: any) => m.role)).toEqual(["user", "assistant"]);
    expect(JSON.stringify(own.json)).not.toMatch(/cnf_/);
  });
  it("tracks and cancels only on request", async () => {
    const u = await start();
    await u.say("chicken biryani");
    await u.say("yes");
    expect((await u.say("where is my order?")).get("order")!.order.status).toBe("PLACED");
    expect((await u.say("please cancel my order")).get("order")!.order.status).toBe("CANCELLED");
  });
  it("offers the usual after delivery, only while it is still safe", async () => {
    const u = await start();
    await u.say("chicken biryani");
    await u.say("yes");
    t.clock.advance(30 * 60_000);
    await t.rest(u.token, "GET", "/api/orders");
    const s1 = await t.rest(u.token, "GET", "/api/chat/suggestions");
    expect(s1.json.usual.dish).toMatch(/Chicken Biryani/);
    await t.rest(u.token, "PATCH", "/api/me", { diet: "veg" });
    const s2 = await t.rest(u.token, "GET", "/api/chat/suggestions");
    expect(s2.json.usual).toBeNull();
  });
  it("needs a token and a sane message", async () => {
    expect((await t.rest(null, "POST", "/api/chat", { message: "hi" })).status).toBe(401);
    const { token } = await start();
    expect((await t.rest(token, "POST", "/api/chat", { message: "" })).status).toBe(400);
  });
});
