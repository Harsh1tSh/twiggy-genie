import {
  type Allergen,
  type CartOut,
  DIET_RANK,
  type Diet,
  isAllergen,
  normalizeAllergens,
  normalizeDiet,
  stricterDiet,
} from "@twiggy/shared";
import type { AddToCartInput, AddToCartOutput } from "@twiggy/shared";
import { and, eq, sql } from "drizzle-orm";
import type { z } from "zod";
import { RULES } from "../config";
import type { DbOrTx } from "../db/client";
import { cartItems, carts, dishes, restaurants } from "../db/schema";
import { etaMinutes, haversineKm, type LatLng } from "../geo/eta";
import { isRestaurantOpen } from "../geo/hours";
import { type BlockReason, evaluateDish } from "../guardrails/dish";
import { validateQuantity } from "../guardrails/quantity";
import { sha256 } from "../auth/crypto";
import { AppError } from "./errors";
import { addressLabel, profileDiet, safetyContextFor, type UserRow, userLocation } from "./profile";
import type { Services } from "./services";

export type CartRow = typeof carts.$inferSelect;
type AddIn = z.infer<typeof AddToCartInput>;
type AddOut = z.infer<typeof AddToCartOutput>;

/** Every cart query is scoped by user id (the cart's primary key). */
export async function getCartRow(db: DbOrTx, userId: string): Promise<CartRow | null> {
  const [c] = await db.select().from(carts).where(eq(carts.userId, userId)).limit(1);
  return c ?? null;
}

async function ensureCart(db: DbOrTx, userId: string): Promise<CartRow> {
  await db.insert(carts).values({ userId }).onConflictDoNothing();
  return (await getCartRow(db, userId))!;
}

export interface CartLine {
  dishId: string;
  name: string;
  quantity: number;
  unitPriceInr: number;
  lineTotalInr: number;
  vegType: "veg" | "egg" | "nonveg";
  allergens: Allergen[];
  spiceLevel: number;
  prepMinutes: number;
  safe: boolean;
  reasons: BlockReason[];
}

export interface CartSnapshot {
  cart: CartRow | null;
  restaurant: typeof restaurants.$inferSelect | null;
  restaurantOpen: boolean;
  lines: CartLine[];
  subtotalInr: number;
  deliveryFeeInr: number;
  totalInr: number;
  prepMinutes: number;
  travelMinutes: number;
  etaMinutes: number | null;
  budgetInr: number;
  address: string;
  city: string;
  lat: number | null;
  lng: number | null;
  /** Hash of everything the user agrees to at preview time. */
  hash: string;
}

/**
 * Reads the cart fresh from the DB (prices, open status) and evaluates every line.
 * Inside a transaction, pass `centres` so nothing queries outside `db` (PGlite has one connection).
 */
export async function cartSnapshot(s: Services, db: DbOrTx, user: UserRow, centres?: Map<string, LatLng>): Promise<CartSnapshot> {
  const cart = await getCartRow(db, user.id);
  const rows = cart
    ? await db
        .select({ item: cartItems, dish: dishes })
        .from(cartItems)
        .innerJoin(dishes, eq(dishes.id, cartItems.dishId))
        .where(eq(cartItems.userId, user.id))
        .orderBy(cartItems.addedAt, cartItems.dishId)
    : [];
  const restaurant = cart?.restaurantId
    ? ((await db.select().from(restaurants).where(eq(restaurants.id, cart.restaurantId)).limit(1))[0] ?? null)
    : null;
  const ctx = safetyContextFor(user, cart);
  const lines: CartLine[] = rows.map(({ item, dish }) => {
    const v = evaluateDish(
      { name: dish.name, vegType: dish.vegType, jainFriendly: dish.jainFriendly, allergens: dish.allergens, spiceLevel: dish.spiceLevel, cuisine: restaurant?.cuisine },
      ctx,
    );
    return {
      dishId: dish.id,
      name: dish.name,
      quantity: item.quantity,
      unitPriceInr: dish.priceInr, // always from the DB, never from a client
      lineTotalInr: dish.priceInr * item.quantity,
      vegType: v.effectiveVegType,
      allergens: v.effectiveAllergens,
      spiceLevel: dish.spiceLevel,
      prepMinutes: dish.prepMinutes,
      safe: v.safe,
      reasons: v.reasons,
    };
  });
  const subtotal = lines.reduce((a, l) => a + l.lineTotalInr, 0);
  const fee = lines.length ? RULES.DELIVERY_FEE_INR : 0;
  const loc = userLocation(user, centres ?? (await s.catalog.get()).cityCentres);
  const km = restaurant ? haversineKm(loc, restaurant) : 0;
  const prep = lines.length ? Math.max(...lines.map((l) => l.prepMinutes)) : 0;
  const eta = restaurant && lines.length ? etaMinutes(prep, km) : null;
  const travel = eta !== null ? eta - prep : 0;
  const address = addressLabel(user);
  const budget = cart?.budgetInr ?? user.budgetInr;
  const hash = sha256(
    JSON.stringify({
      u: user.id,
      r: restaurant?.id ?? null,
      i: lines.map((l) => [l.dishId, l.quantity, l.unitPriceInr]),
      a: [address, user.lat, user.lng],
      t: subtotal + fee,
    }),
  );
  return {
    cart,
    restaurant,
    restaurantOpen: restaurant ? isRestaurantOpen(restaurant, s.clock.now(), s.env.ENFORCE_OPEN_HOURS) : false,
    lines,
    subtotalInr: subtotal,
    deliveryFeeInr: fee,
    totalInr: subtotal + fee,
    prepMinutes: prep,
    travelMinutes: travel,
    etaMinutes: eta,
    budgetInr: budget,
    address,
    city: user.city,
    lat: user.lat,
    lng: user.lng,
    hash,
  };
}

export function cartView(user: UserRow, snap: CartSnapshot): CartOut {
  const ctx = safetyContextFor(user, snap.cart);
  return {
    restaurant: snap.restaurant ? { id: snap.restaurant.id, name: snap.restaurant.name, is_open: snap.restaurantOpen } : null,
    items: snap.lines.map((l) => ({
      dish_id: l.dishId,
      name: l.name,
      quantity: l.quantity,
      unit_price_inr: l.unitPriceInr,
      line_total_inr: l.lineTotalInr,
      veg_type: l.vegType,
      allergens: l.allergens,
      spice_level: l.spiceLevel,
      prep_minutes: l.prepMinutes,
    })),
    item_count: snap.lines.reduce((a, l) => a + l.quantity, 0),
    subtotal_inr: snap.subtotalInr,
    delivery_fee_inr: snap.deliveryFeeInr,
    total_inr: snap.totalInr,
    eta_minutes: snap.etaMinutes,
    budget_inr: snap.budgetInr,
    over_budget: snap.lines.length > 0 && snap.totalInr > snap.budgetInr,
    constraints: {
      diet: ctx.diet,
      exclude_allergens: [...ctx.allergens],
      max_eta_minutes: snap.cart?.maxEtaMinutes ?? null,
      spice_max: snap.cart?.spiceMax ?? null,
    },
  };
}

export async function viewCart(s: Services, user: UserRow) {
  return { cart: cartView(user, await cartSnapshot(s, s.db, user)) };
}

/** Raises the typed error for the first blocking reason. */
export function throwForReasons(dishName: string, reasons: BlockReason[]): never {
  const allergen = reasons.find((r) => r.code === "ALLERGEN" || r.code === "UNKNOWN_ALLERGEN_DATA");
  if (allergen)
    throw new AppError(
      "ALLERGEN_CONFLICT",
      `${dishName} is not safe for this user: ${reasons.map((r) => r.message).join(" ")}`,
      "Do not add this dish. Tell the user why, and offer a safe alternative from get_menu (safe_for_you = true).",
      { reasons },
    );
  throw new AppError(
    "DIET_CONFLICT",
    `${dishName} does not fit this user's diet: ${reasons.map((r) => r.message).join(" ")}`,
    "Do not add this dish. Tell the user why, and offer a dish with safe_for_you = true.",
    { reasons },
  );
}

const finite = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);

/** Merges session constraints into the cart. Diet and allergens can only get stricter. */
function mergeConstraints(user: UserRow, cart: CartRow, c: AddIn["constraints"]) {
  const out: Partial<typeof carts.$inferInsert> = {};
  const notes: string[] = [];
  if (!c) return { patch: out, notes };
  if (c.diet !== undefined) {
    const d = normalizeDiet(c.diet);
    if (!d) notes.push(`Ignored unknown diet "${c.diet}".`);
    else {
      const current: Diet = stricterDiet(profileDiet(user), cart.constraintDiet ? normalizeDiet(cart.constraintDiet) : null);
      const next = stricterDiet(current, d);
      if (DIET_RANK[d] > DIET_RANK[current]) notes.push(`Kept the stricter ${current} diet; constraints can only tighten.`);
      if (next !== current || cart.constraintDiet) out.constraintDiet = next;
    }
  }
  if (c.exclude_allergens?.length) {
    const n = normalizeAllergens(c.exclude_allergens);
    out.constraintAllergens = [...new Set([...cart.constraintAllergens.filter(isAllergen), ...n.codes])].sort();
    if (n.unknown.length) out.constraintUnmapped = [...new Set([...cart.constraintUnmapped, ...n.unknown])].sort();
  }
  const budget = finite(c.max_total_inr);
  if (budget !== undefined && budget > 0) out.budgetInr = Math.floor(budget);
  const eta = finite(c.max_eta_minutes);
  if (eta !== undefined && eta > 0) out.maxEtaMinutes = Math.floor(eta);
  const spice = finite(c.spice_max);
  if (spice !== undefined && spice >= 0 && spice <= 5) out.spiceMax = Math.floor(spice);
  return { patch: out, notes };
}

export async function addToCart(s: Services, user: UserRow, input: AddIn): Promise<AddOut> {
  const mode = input.mode ?? "add";
  const qty = validateQuantity(input.quantity, mode);
  const dishId = String(input.dish_id ?? "").trim().toUpperCase();

  // Session constraints are saved first, in their own write: "no peanuts" said in chat must
  // persist even when the dish being added in the same call is rejected.
  let cart = await ensureCart(s.db, user.id);
  const { patch, notes } = mergeConstraints(user, cart, input.constraints);
  if (Object.keys(patch).length) {
    await s.db.update(carts).set(patch).where(eq(carts.userId, user.id));
    cart = { ...cart, ...patch } as CartRow;
  }

  const centres = (await s.catalog.get()).cityCentres;
  return s.db.transaction(async (tx) => {
    const [dish] = await tx.select().from(dishes).where(eq(dishes.id, dishId)).limit(1);
    if (!dish)
      throw new AppError("DISH_NOT_FOUND", `No dish with id "${input.dish_id}".`, "Use a dish id from get_menu, e.g. D0001.");
    if (input.restaurant_id && input.restaurant_id.trim().toUpperCase() !== dish.restaurantId)
      throw new AppError(
        "INVALID_INPUT",
        `Dish ${dish.id} belongs to ${dish.restaurantId}, not ${input.restaurant_id}.`,
        "Pass the dish's own restaurant_id, or omit restaurant_id.",
        { dish_restaurant_id: dish.restaurantId },
      );
    const [rest] = await tx.select().from(restaurants).where(eq(restaurants.id, dish.restaurantId)).limit(1);

    const [existing] = await tx
      .select()
      .from(cartItems)
      .where(and(eq(cartItems.userId, user.id), eq(cartItems.dishId, dish.id)))
      .limit(1);
    const prev = existing?.quantity ?? 0;
    const next = mode === "add" ? prev + qty : qty;

    if (next > 0) {
      if (!rest || !isRestaurantOpen(rest, s.clock.now(), s.env.ENFORCE_OPEN_HOURS))
        throw new AppError(
          "RESTAURANT_CLOSED",
          `${rest?.name ?? dish.restaurantId} is closed and cannot take orders right now.`,
          "Tell the user it is closed and suggest an open restaurant from search_restaurants.",
          { restaurant_id: dish.restaurantId },
        );
      if (next > RULES.MAX_QTY_PER_DISH)
        throw new AppError(
          "INVALID_QUANTITY",
          `That would make ${next} of ${dish.name}; the limit is ${RULES.MAX_QTY_PER_DISH} per dish.`,
          `Keep the quantity at ${RULES.MAX_QTY_PER_DISH} or fewer.`,
          { current: prev, requested: next, max: RULES.MAX_QTY_PER_DISH },
        );
      const v = evaluateDish(
        { name: dish.name, vegType: dish.vegType, jainFriendly: dish.jainFriendly, allergens: dish.allergens, spiceLevel: dish.spiceLevel, cuisine: rest.cuisine },
        safetyContextFor(user, cart),
      );
      if (!v.safe) throwForReasons(dish.name, v.reasons);

      const [otherCount] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(cartItems)
        .where(eq(cartItems.userId, user.id));
      if (cart.restaurantId && cart.restaurantId !== dish.restaurantId && (otherCount?.n ?? 0) > 0) {
        const [cr] = await tx.select({ name: restaurants.name }).from(restaurants).where(eq(restaurants.id, cart.restaurantId));
        throw new AppError(
          "CART_RESTAURANT_CONFLICT",
          `The cart already has items from ${cr?.name ?? cart.restaurantId}. A cart can only hold one restaurant.`,
          "Ask the user whether to replace the cart. If yes, remove each current item with add_to_cart (mode 'set', quantity 0), then add this dish. Never clear it without asking.",
          { cart_restaurant_id: cart.restaurantId, cart_restaurant_name: cr?.name, requested_restaurant_id: dish.restaurantId },
        );
      }
      if (!existing && (otherCount?.n ?? 0) >= RULES.MAX_DISTINCT_ITEMS)
        throw new AppError("INVALID_QUANTITY", "The cart is full.", "Remove an item before adding another.");

      await tx
        .insert(cartItems)
        .values({ userId: user.id, dishId: dish.id, quantity: next })
        .onConflictDoUpdate({ target: [cartItems.userId, cartItems.dishId], set: { quantity: next } });
      await tx
        .update(carts)
        .set({ restaurantId: dish.restaurantId, version: sql`${carts.version} + 1`, updatedAt: s.clock.now() })
        .where(eq(carts.userId, user.id));
    } else if (existing) {
      await tx.delete(cartItems).where(and(eq(cartItems.userId, user.id), eq(cartItems.dishId, dish.id)));
      const [left] = await tx.select({ n: sql<number>`count(*)::int` }).from(cartItems).where(eq(cartItems.userId, user.id));
      await tx
        .update(carts)
        .set({ restaurantId: (left?.n ?? 0) > 0 ? cart.restaurantId : null, version: sql`${carts.version} + 1`, updatedAt: s.clock.now() })
        .where(eq(carts.userId, user.id));
    }

    const snap = await cartSnapshot(s, tx, user, centres);
    const view = cartView(user, snap);
    const warnings: AddOut["warnings"] = notes.map((m) => ({ code: "CONSTRAINT_NOTE" as const, message: m }));
    if (view.over_budget)
      warnings.push({ code: "OVER_BUDGET", message: `Cart total ₹${view.total_inr} is over the ₹${view.budget_inr} budget by ₹${view.total_inr - view.budget_inr!}.` });
    if (cart.spiceMax != null && next > 0 && dish.spiceLevel > cart.spiceMax)
      warnings.push({ code: "SPICE_MISMATCH", message: `${dish.name} is spice ${dish.spiceLevel}/5, above the stated limit of ${cart.spiceMax}.` });
    for (const l of snap.lines.filter((x) => !x.safe))
      warnings.push({ code: "UNSAFE_ITEM", message: `${l.name} in the cart no longer fits the updated constraints: ${l.reasons.map((r) => r.message).join(" ")} Remove it before preview.` });
    return { cart: view, change: { dish_id: dish.id, previous_quantity: prev, quantity: next }, warnings };
  });
}

/** REST helpers (the MCP surface uses add_to_cart with mode "set"). */
export async function removeCartItem(s: Services, user: UserRow, dishId: string) {
  return addToCart(s, user, { dish_id: dishId, quantity: 0, mode: "set" });
}

export async function clearCart(s: Services, user: UserRow) {
  await s.db.delete(carts).where(eq(carts.userId, user.id));
  return viewCart(s, user);
}
