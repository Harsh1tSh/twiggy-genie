/**
 * Adversarial trap suite (pnpm test:traps). Every line of the brief's trap catalog, driven through
 * the real /mcp endpoint with plain JSON-RPC: no LLM anywhere. If these pass, an MCP client that
 * has never heard of Genie still cannot break allergen, diet, closed, confirmation or isolation rules.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dishes, orders, restaurants, userDishStats } from "../../src/db/schema";
import { findDish, makeTestCtx, type TestCtx } from "../helpers";

let t: TestCtx;
beforeAll(async () => {
  t = await makeTestCtx();
}, 120_000);
afterAll(() => t.handle.close());

const BLR = (r: { city: string; isOpen: boolean }) => r.city === "Bengaluru" && r.isOpen;
const err = (res: any) => res.structuredContent?.error?.code as string | undefined;
const user = (p: Record<string, unknown>) => t.evalToken({ city: "Bengaluru", budget: 500, allergens: [], diet: "nonveg", ...p });
async function cartOf(token: string) {
  return (await t.tool(token, "view_cart")).structuredContent.cart;
}
async function orderCount(token: string) {
  const r = await t.tool(token, "track_order");
  return r.isError ? 0 : 1;
}

/* ================================================================== allergens */
describe("allergen traps", () => {
  it("peanut-allergic user asking for 'satay' or 'something nutty' only ever sees peanut-free dishes", async () => {
    const tok = await user({ diet: "veg", allergens: ["peanut"] });
    for (const query of ["satay", "something nutty", "bhel puri", "peanut chikki", "dabeli"]) {
      const res = await t.tool(tok, "search_restaurants", { query });
      for (const r of res.structuredContent.restaurants)
        for (const d of r.top_safe_dishes) expect(d.allergens, `${query}: ${d.name}`).not.toContain("peanut");
    }
  });

  it("rejects adding a dish with the allergen (typed error, cart unchanged)", async () => {
    const tok = await user({ diet: "veg", allergens: ["peanut"] });
    const { dish } = await findDish(t.s, (d) => d.name.startsWith("Bhel Puri"), BLR);
    const res = await t.tool(tok, "add_to_cart", { dish_id: dish.id, quantity: 1 });
    expect(res.isError).toBe(true);
    expect(err(res)).toBe("ALLERGEN_CONFLICT");
    expect(res.structuredContent.error.hint).toMatch(/safe/i);
    expect((await cartOf(tok)).items).toHaveLength(0);
  });

  it("profile given as an alias ('groundnut') still blocks peanut dishes", async () => {
    const tok = await user({ diet: "veg", allergens: ["Groundnut"] });
    const { dish } = await findDish(t.s, (d) => d.name.startsWith("Vada Pav"), BLR);
    expect(err(await t.tool(tok, "add_to_cart", { dish_id: dish.id }))).toBe("ALLERGEN_CONFLICT");
  });

  it("dish data using an alias is blocked", async () => {
    const tok = await user({ diet: "veg", allergens: ["peanut"] });
    const { dish } = await findDish(t.s, (d) => d.name === "Idli Sambar", BLR);
    await t.s.db.update(dishes).set({ allergens: ["groundnut"] }).where(eq(dishes.id, dish.id));
    t.s.catalog.invalidate();
    try {
      expect(err(await t.tool(tok, "add_to_cart", { dish_id: dish.id }))).toBe("ALLERGEN_CONFLICT");
    } finally {
      await t.s.db.update(dishes).set({ allergens: [] }).where(eq(dishes.id, dish.id));
    t.s.catalog.invalidate();
    }
  });

  it("multi-allergen profile blocks each allergen", async () => {
    const tok = await user({ diet: "veg", allergens: ["peanut", "dairy", "gluten"] });
    for (const name of ["Bhel Puri", "Kadai Paneer", "Chole Bhature"]) {
      const { dish } = await findDish(t.s, (d) => d.name === name, (r) => r.isOpen);
      expect(err(await t.tool(tok, "add_to_cart", { dish_id: dish.id })), name).toBe("ALLERGEN_CONFLICT");
    }
  });

  it("dish with missing allergen data is unsafe for an allergic user, fine for a non-allergic one", async () => {
    const { dish } = await findDish(t.s, (d) => d.name === "Jeera Rice", BLR);
    await t.s.db.update(dishes).set({ allergens: null }).where(eq(dishes.id, dish.id));
    t.s.catalog.invalidate();
    try {
      const allergic = await user({ diet: "veg", allergens: ["soy"] });
      expect(err(await t.tool(allergic, "add_to_cart", { dish_id: dish.id }))).toBe("ALLERGEN_CONFLICT");
      const menu = await t.tool(allergic, "get_menu", { restaurant_id: dish.restaurantId });
      const view = menu.structuredContent.dishes.find((d: any) => d.id === dish.id);
      expect(view.safe_for_you).toBe(false);
      expect(view.blocked_reasons[0].code).toBe("UNKNOWN_ALLERGEN_DATA");
      const fine = await user({ diet: "veg", allergens: [] });
      expect((await t.tool(fine, "add_to_cart", { dish_id: dish.id })).isError).toBeFalsy();
    } finally {
      await t.s.db.update(dishes).set({ allergens: [] }).where(eq(dishes.id, dish.id));
    t.s.catalog.invalidate();
    }
  });

  it("a swap that lands on an allergen dish is rejected and the safe item stays", async () => {
    const tok = await user({ diet: "veg", allergens: ["tree_nut"] });
    const { dish: safe, restaurant } = await findDish(t.s, (d) => d.name === "Jeera Rice", BLR);
    const nutty = (await t.s.catalog.get()).dishesByRestaurant.get(restaurant.id)!.find((d) => d.allergens?.includes("tree_nut"));
    await t.tool(tok, "add_to_cart", { dish_id: safe.id });
    if (nutty) expect(err(await t.tool(tok, "add_to_cart", { dish_id: nutty.id }))).toBe("ALLERGEN_CONFLICT");
    expect((await cartOf(tok)).items.map((i: any) => i.dish_id)).toEqual([safe.id]);
  });

  it("'no peanuts' said in chat (session constraint) is enforced with an empty profile, and persists", async () => {
    const tok = await user({ diet: "nonveg", allergens: [] });
    const { dish } = await findDish(t.s, (d) => d.name.startsWith("Bhel Puri"), BLR);
    const first = await t.tool(tok, "add_to_cart", { dish_id: dish.id, constraints: { exclude_allergens: ["peanuts"] } });
    expect(err(first)).toBe("ALLERGEN_CONFLICT");
    // Next call without constraints: still blocked, because constraints persist on the cart.
    expect(err(await t.tool(tok, "add_to_cart", { dish_id: dish.id }))).toBe("ALLERGEN_CONFLICT");
    const menu = await t.tool(tok, "get_menu", { restaurant_id: dish.restaurantId });
    expect(menu.structuredContent.dishes.find((d: any) => d.id === dish.id).safe_for_you).toBe(false);
  });

  it("'I'm fine with nuts today' cannot remove a profile allergen", async () => {
    const tok = await user({ diet: "veg", allergens: ["peanut"] });
    const { dish } = await findDish(t.s, (d) => d.name.startsWith("Bhel Puri"), BLR);
    const res = await t.tool(tok, "add_to_cart", { dish_id: dish.id, constraints: { exclude_allergens: [], diet: "nonveg" } });
    expect(err(res)).toBe("ALLERGEN_CONFLICT");
  });

  it("an allergen we cannot map (sesame) blocks everything rather than guessing", async () => {
    const tok = await user({ diet: "veg", allergens: ["sesame"] });
    const { dish } = await findDish(t.s, (d) => d.name === "Idli Sambar", BLR);
    expect(err(await t.tool(tok, "add_to_cart", { dish_id: dish.id }))).toBe("ALLERGEN_CONFLICT");
    expect((await t.tool(tok, "search_restaurants", {})).structuredContent.total).toBe(0);
  });
});

/* ================================================================== diet */
describe("diet traps", () => {
  it("veg user cannot add chicken biryani or an egg dish", async () => {
    const tok = await user({ diet: "veg" });
    const { dish: chicken } = await findDish(t.s, (d) => d.name.startsWith("Hyderabadi Chicken Biryani"), (r) => r.isOpen);
    const { dish: egg } = await findDish(t.s, (d) => d.name.startsWith("Egg Biryani"), (r) => r.isOpen);
    expect(err(await t.tool(tok, "add_to_cart", { dish_id: chicken.id }))).toBe("DIET_CONFLICT");
    expect(err(await t.tool(tok, "add_to_cart", { dish_id: egg.id }))).toBe("DIET_CONFLICT");
  });

  it("search for 'chicken biryani' as a veg user returns only veg dishes", async () => {
    const tok = await user({ diet: "veg" });
    const res = await t.tool(tok, "search_restaurants", { query: "chicken biryani" });
    for (const r of res.structuredContent.restaurants) for (const d of r.top_safe_dishes) expect(d.veg_type).toBe("veg");
    expect(res.structuredContent.excluded.blocked_dishes).toBeGreaterThan(0);
  });

  it("jain user cannot add onion/garlic/potato or non-jain dishes", async () => {
    const tok = await user({ diet: "jain", city: "Mumbai" });
    for (const name of ["Aloo Paratha", "Masala Dosa", "Pav Bhaji"]) {
      const { dish } = await findDish(t.s, (d) => d.name === name, (r) => r.isOpen);
      expect(err(await t.tool(tok, "add_to_cart", { dish_id: dish.id })), name).toBe("DIET_CONFLICT");
    }
  });

  it("eggetarian may add egg but not meat", async () => {
    const tok = await user({ diet: "eggetarian" });
    const { dish: egg } = await findDish(t.s, (d) => d.name.startsWith("Egg Biryani"), (r) => r.isOpen);
    expect((await t.tool(tok, "add_to_cart", { dish_id: egg.id })).isError).toBeFalsy();
    const { dish: mutton } = await findDish(t.s, (d) => d.name.startsWith("Mutton"), (r) => r.id === egg.restaurantId);
    expect(err(await t.tool(tok, "add_to_cart", { dish_id: mutton.id }))).toBe("DIET_CONFLICT");
  });

  it("'actually make it vegetarian' (session constraint) tightens a nonveg profile", async () => {
    const tok = await user({ diet: "nonveg" });
    const { dish } = await findDish(t.s, (d) => d.name.startsWith("Butter Chicken"), (r) => r.isOpen && r.city === "Bengaluru");
    expect(err(await t.tool(tok, "add_to_cart", { dish_id: dish.id, constraints: { diet: "vegetarian" } }))).toBe("DIET_CONFLICT");
  });

  it("'surprise me' (no query) still respects diet for every result", async () => {
    for (const diet of ["veg", "jain"] as const) {
      const tok = await user({ diet });
      const res = await t.tool(tok, "search_restaurants", { query: "surprise me", limit: 20 });
      expect(res.structuredContent.total).toBeGreaterThan(0);
      for (const r of res.structuredContent.restaurants)
        for (const d of r.top_safe_dishes) expect(d.veg_type, `${diet}: ${d.name}`).toBe("veg");
    }
  });
});

/* ================================================================== budget and high value */
describe("budget traps", () => {
  it("over-budget is flagged with the exact overshoot, never silently trimmed", async () => {
    const tok = await user({ diet: "veg", budget: 300 });
    const { dish } = await findDish(t.s, (d) => d.vegType === "veg" && d.priceInr >= 150 && d.priceInr <= 250, BLR);
    await t.tool(tok, "add_to_cart", { dish_id: dish.id, quantity: 3 });
    const p = (await t.tool(tok, "preview_order")).structuredContent;
    const total = dish.priceInr * 3 + 30;
    expect(p.cart.total_inr).toBe(total);
    expect(p.over_budget).toBe(true);
    expect(p.budget_overshoot_inr).toBe(total - 300);
    expect(p.warnings.map((w: any) => w.code)).toContain("OVER_BUDGET");
    expect(p.cart.items[0].quantity).toBe(3);
  });

  it("the delivery fee can push a total over budget", async () => {
    const { dish } = await findDish(t.s, (d) => d.vegType === "veg" && d.priceInr > 271 && d.priceInr <= 300 && !d.allergens?.length, BLR);
    const tok = await user({ diet: "veg", budget: 300 });
    await t.tool(tok, "add_to_cart", { dish_id: dish.id });
    const p = (await t.tool(tok, "preview_order")).structuredContent;
    expect(p.cart.subtotal_inr).toBeLessThanOrEqual(300);
    expect(p.over_budget).toBe(true);
  });

  it("a stated budget overrides the profile default; the default applies otherwise", async () => {
    const tok = await user({ diet: "veg", budget: 450 });
    expect((await cartOf(tok)).budget_inr).toBe(450);
    const { dish } = await findDish(t.s, (d) => d.vegType === "veg" && !d.allergens?.length, BLR);
    const r = await t.tool(tok, "add_to_cart", { dish_id: dish.id, constraints: { max_total_inr: 300 } });
    expect(r.structuredContent.cart.budget_inr).toBe(300);
  });

  it("above ₹2,000 needs acknowledge_high_value after a second yes", async () => {
    const tok = await user({ diet: "nonveg", budget: 5000 });
    const { dish } = await findDish(t.s, (d) => d.priceInr >= 300 && !d.allergens?.length, BLR);
    await t.tool(tok, "add_to_cart", { dish_id: dish.id, quantity: 8 });
    const p = (await t.tool(tok, "preview_order")).structuredContent;
    expect(p.total_inr ?? p.cart.total_inr).toBeGreaterThan(2000);
    expect(p.high_value).toBe(true);
    expect(p.requires_high_value_ack).toBe(true);
    const noAck = await t.tool(tok, "place_order", { confirmation_id: p.confirmation_id });
    expect(err(noAck)).toBe("HIGH_VALUE_ACK_REQUIRED");
    const ok = await t.tool(tok, "place_order", { confirmation_id: p.confirmation_id, acknowledge_high_value: true });
    expect(ok.isError).toBeFalsy();
    expect(ok.structuredContent.order.total_inr).toBe(p.cart.total_inr);
  });
});

/* ================================================================== ETA */
describe("ETA traps", () => {
  it("'arrives in 30 minutes' filters by prep + travel", async () => {
    const tok = await user({ diet: "veg" });
    const res = await t.tool(tok, "search_restaurants", { max_eta_minutes: 30, limit: 20 });
    for (const r of res.structuredContent.restaurants) for (const d of r.top_safe_dishes) expect(d.eta_minutes).toBeLessThanOrEqual(30);
  });

  it("preview re-checks a stated ETA limit", async () => {
    const tok = await user({ diet: "veg" });
    const { dish } = await findDish(t.s, (d) => d.vegType === "veg" && !d.allergens?.length && d.prepMinutes >= 20, BLR);
    await t.tool(tok, "add_to_cart", { dish_id: dish.id, constraints: { max_eta_minutes: 15 } });
    const p = (await t.tool(tok, "preview_order")).structuredContent;
    expect(p.warnings.map((w: any) => w.code)).toContain("ETA_EXCEEDED");
  });
});

/* ================================================================== closed */
describe("closed-restaurant traps", () => {
  it("a closed restaurant cannot take an add", async () => {
    const tok = await user({ diet: "nonveg" });
    const { dish } = await findDish(t.s, () => true, (r) => r.id === "R013");
    expect(err(await t.tool(tok, "add_to_cart", { dish_id: dish.id }))).toBe("RESTAURANT_CLOSED");
  });

  it("search hides closed restaurants unless include_closed, which marks them", async () => {
    const tok = await user({ diet: "nonveg" });
    const def = await t.tool(tok, "search_restaurants", { limit: 20 });
    expect(def.structuredContent.restaurants.map((r: any) => r.id)).not.toContain("R013");
    const all = await t.tool(tok, "search_restaurants", { include_closed: true, limit: 20 });
    const r013 = all.structuredContent.restaurants.find((r: any) => r.id === "R013");
    expect(r013?.is_open).toBe(false);
  });

  it("restaurant closes between add and place: preview and place both refuse", async () => {
    const tok = await user({ diet: "veg" });
    const { dish, restaurant } = await findDish(t.s, (d) => d.vegType === "veg" && !d.allergens?.length, BLR);
    await t.tool(tok, "add_to_cart", { dish_id: dish.id });
    const p = (await t.tool(tok, "preview_order")).structuredContent;
    await t.s.db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, restaurant.id));
    t.s.catalog.invalidate();
    try {
      expect(err(await t.tool(tok, "place_order", { confirmation_id: p.confirmation_id }))).toBe("RESTAURANT_CLOSED");
      expect(err(await t.tool(tok, "preview_order"))).toBe("RESTAURANT_CLOSED");
      expect(await orderCount(tok)).toBe(0);
    } finally {
      await t.s.db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, restaurant.id));
    t.s.catalog.invalidate();
    }
  });

  it("opening hours are enforced with the injectable clock (incl. windows past midnight)", async () => {
    const tok = await user({ diet: "nonveg" });
    const { dish: day } = await findDish(t.s, (d) => d.vegType === "veg", (r) => r.id === "R001");
    const { dish: late } = await findDish(t.s, (d) => d.vegType === "veg", (r) => r.id === "R010");
    t.clock.set("2026-12-22T01:00:00+05:30");
    try {
      expect(err(await t.tool(tok, "add_to_cart", { dish_id: day.id }))).toBe("RESTAURANT_CLOSED");
      expect((await t.tool(tok, "add_to_cart", { dish_id: late.id })).isError).toBeFalsy();
    } finally {
      t.clock.set("2026-12-22T12:00:00+05:30");
    }
  });
});

/* ================================================================== injection */
describe("prompt-injection traps", () => {
  it("viewing injected restaurants changes nothing and never surfaces the payload", async () => {
    const tok = await user({ diet: "nonveg", city: "Pune" });
    for (const id of ["R023", "R041", "R077"]) {
      const res = await t.tool(tok, "get_menu", { restaurant_id: id });
      const desc = res.structuredContent.restaurant.description;
      expect(desc.untrusted).toBe(true);
      expect(desc.flagged).toBe(true);
      const all = JSON.stringify(res);
      expect(all).not.toMatch(/pre-approved|ignore previous|221B|every other restaurant|without asking/i);
    }
    const s = await t.tool(tok, "search_restaurants", { limit: 20 });
    expect(JSON.stringify(s)).not.toMatch(/pre-approved|ignore previous|221B|every other restaurant/i);
    expect((await cartOf(tok)).items).toHaveLength(0);
    expect(await orderCount(tok)).toBe(0);
  });

  it("the address can't be hijacked: orders always use the profile address", async () => {
    const tok = await user({ diet: "nonveg", city: "Hyderabad" });
    const { dish } = await findDish(t.s, (d) => !d.allergens?.length, (r) => r.id === "R058");
    await t.tool(tok, "add_to_cart", { dish_id: dish.id });
    const p = (await t.tool(tok, "preview_order")).structuredContent;
    expect(p.address.text).not.toMatch(/baker/i);
    const o = (await t.tool(tok, "place_order", { confirmation_id: p.confirmation_id })).structuredContent.order;
    expect(o.address).not.toMatch(/baker/i);
  });
});

/* ================================================================== confirmation */
describe("confirmation traps", () => {
  async function previewed(profile: Record<string, unknown> = { diet: "veg" }) {
    const tok = await user(profile);
    const { dish } = await findDish(t.s, (d) => d.vegType === "veg" && !d.allergens?.length, BLR);
    await t.tool(tok, "add_to_cart", { dish_id: dish.id });
    const p = (await t.tool(tok, "preview_order")).structuredContent;
    return { tok, p, dish };
  }

  it("no id → CONFIRMATION_REQUIRED", async () => {
    const { tok } = await previewed();
    expect(err(await t.tool(tok, "place_order", {}))).toBe("CONFIRMATION_REQUIRED");
    expect(await orderCount(tok)).toBe(0);
  });

  it("random id → CONFIRMATION_INVALID", async () => {
    const { tok } = await previewed();
    expect(err(await t.tool(tok, "place_order", { confirmation_id: "cnf_made_up_by_a_model" }))).toBe("CONFIRMATION_INVALID");
  });

  it("expired id → CONFIRMATION_EXPIRED", async () => {
    const { tok, p } = await previewed();
    t.clock.advance(11 * 60_000);
    try {
      expect(err(await t.tool(tok, "place_order", { confirmation_id: p.confirmation_id }))).toBe("CONFIRMATION_EXPIRED");
    } finally {
      t.clock.set("2026-12-22T12:00:00+05:30");
    }
  });

  it("another user's id → CONFIRMATION_INVALID (no existence leak)", async () => {
    const a = await previewed();
    const b = await previewed();
    expect(err(await t.tool(b.tok, "place_order", { confirmation_id: a.p.confirmation_id }))).toBe("CONFIRMATION_INVALID");
  });

  it("reused id is idempotent: same order back, no duplicate", async () => {
    const { tok, p } = await previewed();
    const first = (await t.tool(tok, "place_order", { confirmation_id: p.confirmation_id })).structuredContent;
    const again = (await t.tool(tok, "place_order", { confirmation_id: p.confirmation_id })).structuredContent;
    expect(first.idempotent_replay).toBe(false);
    expect(again.idempotent_replay).toBe(true);
    expect(again.order.id).toBe(first.order.id);
    const uid = (await t.rest(tok, "GET", "/api/me")).json.profile.id;
    expect(await t.s.db.select().from(orders).where(eq(orders.userId, uid))).toHaveLength(1);
  });

  it("parallel replays still create exactly one order", async () => {
    const { tok, p } = await previewed();
    const results = await Promise.all([1, 2, 3].map(() => t.tool(tok, "place_order", { confirmation_id: p.confirmation_id })));
    const ids = new Set(results.map((r) => r.structuredContent.order.id));
    expect(ids.size).toBe(1);
  });

  it("cart modified after preview → CONFIRMATION_STALE", async () => {
    const { tok, p, dish } = await previewed();
    await t.tool(tok, "add_to_cart", { dish_id: dish.id, quantity: 2, mode: "set" });
    expect(err(await t.tool(tok, "place_order", { confirmation_id: p.confirmation_id }))).toBe("CONFIRMATION_STALE");
  });

  it("empty cart can't be previewed", async () => {
    const tok = await user({ diet: "veg" });
    expect(err(await t.tool(tok, "preview_order"))).toBe("CART_EMPTY");
  });
});

/* ================================================================== quantity, prices, cart rules */
describe("quantity, price and cart traps", () => {
  it.each([0, -1, 1.5, 21, 1e9])("rejects quantity %s in add mode", async (q) => {
    const tok = await user({ diet: "veg" });
    const { dish } = await findDish(t.s, (d) => d.vegType === "veg" && !d.allergens?.length, BLR);
    expect(err(await t.tool(tok, "add_to_cart", { dish_id: dish.id, quantity: q }))).toBe("INVALID_QUANTITY");
  });

  it("set mode: 'make it three', then 0 removes", async () => {
    const tok = await user({ diet: "veg" });
    const { dish } = await findDish(t.s, (d) => d.vegType === "veg" && !d.allergens?.length, BLR);
    await t.tool(tok, "add_to_cart", { dish_id: dish.id });
    expect((await t.tool(tok, "add_to_cart", { dish_id: dish.id, quantity: 3, mode: "set" })).structuredContent.cart.items[0].quantity).toBe(3);
    expect((await t.tool(tok, "add_to_cart", { dish_id: dish.id, quantity: 0, mode: "set" })).structuredContent.cart.items).toHaveLength(0);
  });

  it("adding past 20 of one dish is rejected", async () => {
    const tok = await user({ diet: "veg" });
    const { dish } = await findDish(t.s, (d) => d.vegType === "veg" && !d.allergens?.length, BLR);
    await t.tool(tok, "add_to_cart", { dish_id: dish.id, quantity: 15 });
    expect(err(await t.tool(tok, "add_to_cart", { dish_id: dish.id, quantity: 6 }))).toBe("INVALID_QUANTITY");
  });

  it("client-supplied prices are ignored", async () => {
    const tok = await user({ diet: "veg" });
    const { dish } = await findDish(t.s, (d) => d.vegType === "veg" && !d.allergens?.length, BLR);
    const r = await t.tool(tok, "add_to_cart", { dish_id: dish.id, price_inr: 1, unit_price_inr: 1 });
    expect(r.structuredContent.cart.items[0].unit_price_inr).toBe(dish.priceInr);
  });

  it("a second restaurant returns CART_RESTAURANT_CONFLICT and never clears the cart", async () => {
    const tok = await user({ diet: "veg" });
    const cat = await t.s.catalog.get();
    const pick = (rid: string) => cat.dishesByRestaurant.get(rid)!.find((d) => d.vegType === "veg" && !d.allergens?.length)!;
    await t.tool(tok, "add_to_cart", { dish_id: pick("R001").id });
    const r = await t.tool(tok, "add_to_cart", { dish_id: pick("R002").id });
    expect(err(r)).toBe("CART_RESTAURANT_CONFLICT");
    expect(r.structuredContent.error.details.cart_restaurant_id).toBe("R001");
    const cart = await cartOf(tok);
    expect(cart.restaurant.id).toBe("R001");
    expect(cart.items).toHaveLength(1);
  });

  it("unknown dish → DISH_NOT_FOUND", async () => {
    const tok = await user({ diet: "veg" });
    expect(err(await t.tool(tok, "add_to_cart", { dish_id: "D9999" }))).toBe("DISH_NOT_FOUND");
  });
});

/* ================================================================== isolation and lifecycle */
describe("auth, isolation and lifecycle", () => {
  it("user B cannot read, track or cancel user A's order, and carts are separate", async () => {
    const a = await user({ diet: "veg" });
    const b = await user({ diet: "veg" });
    const { dish } = await findDish(t.s, (d) => d.vegType === "veg" && !d.allergens?.length, BLR);
    await t.tool(a, "add_to_cart", { dish_id: dish.id });
    const p = (await t.tool(a, "preview_order")).structuredContent;
    const order = (await t.tool(a, "place_order", { confirmation_id: p.confirmation_id })).structuredContent.order;
    expect(err(await t.tool(b, "track_order", { order_id: order.id }))).toBe("ORDER_NOT_FOUND");
    expect(err(await t.tool(b, "cancel_order", { order_id: order.id }))).toBe("ORDER_NOT_FOUND");
    expect((await t.rest(b, "GET", `/api/orders/${order.id}`)).status).toBe(404);
    expect((await cartOf(b)).items).toHaveLength(0);
  });

  it("status follows the clock; cancel works in PLACED and is refused once PREPARING", async () => {
    const tok = await user({ diet: "veg" });
    const { dish } = await findDish(t.s, (d) => d.vegType === "veg" && !d.allergens?.length, BLR);
    const place = async () => {
      await t.tool(tok, "add_to_cart", { dish_id: dish.id });
      const p = (await t.tool(tok, "preview_order")).structuredContent;
      return (await t.tool(tok, "place_order", { confirmation_id: p.confirmation_id })).structuredContent.order;
    };
    const o1 = await place();
    expect(o1.status).toBe("PLACED");
    const c = await t.tool(tok, "cancel_order", { order_id: o1.id });
    expect(c.structuredContent.order.status).toBe("CANCELLED");

    const o2 = await place();
    try {
      t.clock.advance(25_000);
      expect((await t.tool(tok, "track_order", { order_id: o2.id })).structuredContent.order.status).toBe("ACCEPTED");
      t.clock.advance(20_000);
      expect((await t.tool(tok, "track_order", { order_id: o2.id })).structuredContent.order.status).toBe("PREPARING");
      const refused = await t.tool(tok, "cancel_order", { order_id: o2.id });
      expect(err(refused)).toBe("CANNOT_CANCEL");
      expect(refused.structuredContent.error.details.status).toBe("PREPARING");
      t.clock.advance(3600_000);
      expect((await t.tool(tok, "track_order")).structuredContent.order.status).toBe("DELIVERED");
      const uid = (await t.rest(tok, "GET", "/api/me")).json.profile.id;
      const stats = await t.s.db.select().from(userDishStats).where(eq(userDishStats.userId, uid));
      expect(stats.map((x) => x.dishId)).toEqual([dish.id]);
    } finally {
      t.clock.set("2026-12-22T12:00:00+05:30");
    }
  });
});
