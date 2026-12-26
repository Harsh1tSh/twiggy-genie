/**
 * Rules-only brain: the last fallback when no LLM is available (no key, rate limits, outage), and
 * a deterministic driver for tests. It uses the same guarded tool executor as the LLM.
 */
import type { CartOut, GetMenuOutput, SearchRestaurantsOutput } from "@twiggy/shared";
import type { z } from "zod";
import { RULES } from "../config";
import type { KnownDish } from "./session";
import type { Turn } from "./harness";
import { cravingTokens, isAffirmative, isEdit, isNegative, quantitiesIn, tokensMatch, wantsCancel, wantsTracking } from "./understand";

type Search = z.infer<typeof SearchRestaurantsOutput>;
type Menu = z.infer<typeof GetMenuOutput>;
const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const line = (d: KnownDish) => `${d.name} from ${d.restaurant}, ${inr(d.price)}, about ${d.eta} min`;

function flatten(r: Search): KnownDish[] {
  return r.restaurants.flatMap((x) =>
    x.top_safe_dishes.map((d) => ({ id: d.id, name: d.name, price: d.price_inr, spice: d.spice_level, eta: d.eta_minutes, restaurant_id: x.id, restaurant: x.name, cuisine: x.cuisine })),
  );
}
const describe = (d: KnownDish) => `${d.name} ${d.restaurant} ${d.cuisine}`;

export async function runRules(t: Turn): Promise<void> {
  const msg = t.message;
  const data = t.session.data;
  const cart = t.cart;
  const tokens = cravingTokens(msg);
  const inCart = cart?.items ?? [];

  if (wantsCancel(msg)) {
    if (!data.last_order_id) return t.say("There's no order in this chat to cancel.");
    const r = await t.exec("cancel_order", { order_id: data.last_order_id });
    return t.say(r.ok ? "Done, your order is cancelled." : (r.error?.message ?? "I couldn't cancel it."));
  }
  if (wantsTracking(msg) && !tokens.some((x) => x !== "order" && x !== "where" && x !== "track" && x !== "status" && x !== "kahan" && x !== "long")) {
    const r = await t.exec("track_order", {});
    if (!r.ok) return t.say("You don't have an order yet. What would you like to eat?");
    const o = r.data.order as { status: string; restaurant: { name: string }; estimated_delivery_at: string };
    return t.say(`Your order from ${o.restaurant.name} is ${o.status.replaceAll("_", " ").toLowerCase()}.`);
  }

  // ---- "start fresh with X": the user agreed to replace the cart
  const fresh = /\bstart (?:fresh|over)(?: with)?\b(.*)/i.exec(msg);
  if (fresh && inCart.length) for (const i of inCart) await t.exec("add_to_cart", { dish_id: i.dish_id, quantity: 0, mode: "set" });
  if (/\bkeep my cart\b/i.test(msg) && inCart.length) return void (await t.preview());

  if (isNegative(msg) && !tokens.length) return t.say(inCart.length ? "No problem, nothing has been ordered. Tell me what to change, or name something else." : "No problem. Tell me whenever you're hungry.");

  // ---- picking from the last shortlist
  const picked = data.offered.filter((d) => tokens.length && tokensMatch(tokens, d.name, "every"));
  const ordinal = /\b(first|1st|pehla)\b/i.test(msg) ? 0 : /\b(second|2nd|doosra)\b/i.test(msg) ? 1 : /\b(third|3rd|teesra)\b/i.test(msg) ? 2 : -1;
  const choice = picked[0] ?? data.offered[ordinal] ?? (isAffirmative(msg) && data.offered.length === 1 && !inCart.length ? data.offered[0] : undefined);
  // "Order 10 X" → "we have no X, how about Y?" → "Y": still ten. Only a pick inherits a quantity.
  const earlier = choice ? data.asks.slice(0, -1).reverse().map((m) => quantitiesIn(m)[0]).find((n) => n !== undefined) : undefined;
  const qty = Math.min(RULES.MAX_QTY_PER_DISH, quantitiesIn(msg)[0] ?? earlier ?? 1);
  if (choice && !isEdit(msg)) return add(t, choice, qty);

  // ---- edits to the cart
  if (isEdit(msg) && !fresh) {
    if (!inCart.length) return t.ask("Your cart is empty, so what should I add?", ["Something spicy", "A biryani", "Surprise me"]);
    return edit(t, cart!, tokens, quantitiesIn(msg)[0]);
  }
  if (isAffirmative(msg) && inCart.length) return void (await t.preview());
  if (/\b(cart|basket)\b/i.test(msg) && inCart.length && !tokens.some((x) => x !== "cart" && x !== "basket")) return void (await t.preview());

  // ---- a new craving
  const c = t.constraintsNow;
  const surprise = /\b(surprise|whatever|anything|recommend|suggest|cheapest|usual)\b/i.test(msg);
  const group = /\b(group|party|team|office|friends|family|everyone)\b/i.test(msg) && !quantitiesIn(msg).length;
  if (group && t.mayClarify) return t.ask("How many people should I order for?", ["4 people", "6 people", "10 people"]);
  const concrete = tokens.length > 0 || surprise || c.diet || c.allergens.length || c.budget || c.maxEta || c.spiceMin || c.spiceMax !== null;
  if (!concrete) {
    if (t.mayClarify) return t.ask("What are you in the mood for?", ["Something spicy", "South Indian", "Surprise me"]);
  }

  const named = /\b(?:from|at)\s+((?:[A-Z][\w']*\s+)+\d+)/.exec(msg)?.[1]?.trim();
  const budget = data.constraints.budget;
  const perDish = budget ? Math.floor((budget - RULES.DELIVERY_FEE_INR) / qty) : undefined;
  const usualPerDish = Math.floor(((cart?.budget_inr ?? RULES.DEFAULT_BUDGET_INR) - RULES.DELIVERY_FEE_INR) / qty);
  const query = named ?? (tokens.length ? tokens.join(" ") : undefined);
  const search = async (args: Record<string, unknown>) => {
    const r = await t.exec("search_restaurants", args);
    return r.ok ? (r.data as unknown as Search) : null;
  };

  let res = await search({ ...(query ? { query } : {}), max_price: perDish ?? usualPerDish });
  let options = res ? flatten(res) : [];
  let near = options; // partial matches: the closest alternatives when the exact dish is missing
  if (named) {
    if (!res?.restaurants.some((r) => r.name.toLowerCase() === named.toLowerCase())) {
      const alt = await search({ sort: "rating", max_price: perDish ?? usualPerDish });
      return offer(t, `I can't find a restaurant called ${named} in your city.`, alt ? flatten(alt) : []);
    }
    options = options.filter((d) => d.restaurant.toLowerCase() === named.toLowerCase());
  } else if (tokens.length) options = options.filter((d) => tokensMatch(tokens, describe(d), "every"));

  if (!options.length && !budget && query) {
    // The usual budget is a default, not a demand: look past it, and let the preview flag it.
    res = await search({ query });
    if (!near.length && res) near = flatten(res);
    options = (res ? flatten(res) : []).filter((d) => tokensMatch(tokens, describe(d), "every") || (named && d.restaurant.toLowerCase() === named.toLowerCase()));
    options.sort((a, b) => a.price - b.price);
  }
  if (!options.length) {
    const alt = await search({ max_price: perDish ?? usualPerDish, sort: "rating" });
    const why = c.allergens.length || (t.cart && t.cart.constraints.exclude_allergens.length) ? "that fits your diet and allergies" : "that fits what you asked for";
    return offer(t, `I couldn't find ${tokens.length ? tokens.join(" ") : "a dish"} ${why}.`, [...near, ...(alt ? flatten(alt) : [])]);
  }
  return add(t, options[0]!, qty);
}

async function offer(t: Turn, lead: string, dishes: KnownDish[]) {
  const seen = new Set<string>();
  const three = dishes.filter((d) => !seen.has(d.restaurant_id) && seen.add(d.restaurant_id)).slice(0, 3);
  const budget = t.session.data.constraints.budget;
  if (!three.length)
    return t.say(budget ? `${lead} Nothing safe for you comes in under ${inr(budget)} with the ${inr(RULES.DELIVERY_FEE_INR)} delivery fee. Want to raise the limit?` : `${lead} Nothing else on our menus can be confirmed safe for you right now.`);
  await t.say(`${lead} These are safe for you:\n${three.map((d, i) => `${i + 1}. ${line(d)}`).join("\n")}\nWant one of them?`);
  t.quickReplies(three.map((d) => d.name));
}

async function add(t: Turn, d: KnownDish, quantity: number) {
  const r = await t.exec("add_to_cart", { dish_id: d.id, quantity, mode: "add" });
  if (r.ok) return void (await t.preview(`I picked ${d.name} from ${d.restaurant}${quantity === 1 ? ", one serving" : ""}.`));
  if (r.error?.code === "CART_RESTAURANT_CONFLICT") {
    await t.say(`Your cart already has food from ${String(r.error.details?.cart_restaurant_name ?? "another restaurant")}, and an order can only come from one place.`);
    return t.quickReplies([`Start fresh with ${d.name}`, "Keep my cart"]);
  }
  await t.say(r.error?.message ?? "I couldn't add that.");
}

async function edit(t: Turn, cart: CartOut, tokens: string[], n: number | undefined) {
  const msg = t.message;
  const target = cart.items.find((i) => tokensMatch(tokens, i.name)) ?? cart.items.find((i) => i.dish_id === t.session.data.last_dish_id) ?? cart.items.at(-1)!;
  if (/\b(remove|hata(o)?|delete)\b/i.test(msg)) {
    if (tokens.length && !tokensMatch(tokens, target.name)) return t.say(`I don't see that in your cart. You have ${cart.items.map((i) => i.name).join(", ")}.`);
    await t.exec("add_to_cart", { dish_id: target.dish_id, quantity: 0, mode: "set" });
    if (!t.cart?.items.length) return t.say(`Removed ${target.name}. Your cart is empty now.`);
    return void (await t.preview(`Removed ${target.name}.`));
  }
  if (/\b(swap|replace|change|instead|less spicy|milder)\b/i.test(msg) || t.constraintsNow.diet) {
    const mild = t.constraintsNow.spiceMax !== null;
    const r = await t.exec("get_menu", { restaurant_id: cart.restaurant!.id, only_safe: true });
    if (!r.ok) return t.say(r.error?.message ?? "I couldn't read the menu.");
    const base = target.name.replace(/\s*\(.*/, "");
    const options = (r.data as unknown as Menu).dishes.filter((d) => d.name.replace(/\s*\(.*/, "") !== base && (!mild || d.spice_level < target.spice_level));
    const next = options[0];
    if (!next) return t.say(`Nothing else at ${cart.restaurant!.name} fits that. Want to try another restaurant?`);
    await t.exec("add_to_cart", { dish_id: target.dish_id, quantity: 0, mode: "set" });
    await t.exec("add_to_cart", { dish_id: next.id, quantity: target.quantity, mode: "set" });
    return void (await t.preview(`Swapped ${target.name} for ${next.name}.`));
  }
  const q = /\b(one more|another one)\b/i.test(msg) ? target.quantity + 1 : /\bdouble it\b/i.test(msg) ? target.quantity * 2 : n;
  if (q === undefined) return t.ask(`What should I change about the ${target.name}?`, ["Make it two", "Remove it", "Something less spicy"]);
  const r = await t.exec("add_to_cart", { dish_id: target.dish_id, quantity: q, mode: "set" });
  if (!r.ok) return t.say(r.error?.message ?? "I couldn't change that.");
  await t.preview(`Made it ${q} × ${target.name}.`);
}
