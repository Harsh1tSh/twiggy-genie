import type { OrderOut, PlaceOrderInput, PlaceOrderOutput, PreviewOrderOutput } from "@twiggy/shared";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import type { z } from "zod";
import { RULES } from "../config";
import type { DbOrTx } from "../db/client";
import { cartItems, carts, orderEvents, orderItems, orderPreviews, orders, userDishStats } from "../db/schema";
import { randomId } from "../auth/crypto";
import { CANCELLABLE, statusAt, timeline } from "../simulator/timeline";
import { cartSnapshot, type CartSnapshot, cartView, throwForReasons } from "./cart";
import { AppError } from "./errors";
import type { UserRow } from "./profile";
import type { Services } from "./services";

type PreviewOut = z.infer<typeof PreviewOrderOutput>;
type PlaceIn = z.infer<typeof PlaceOrderInput>;
type PlaceOut = z.infer<typeof PlaceOrderOutput>;
export type OrderRow = typeof orders.$inferSelect;

/** Checks shared by preview and place: non-empty, open, every item still safe. */
function assertOrderable(snap: CartSnapshot) {
  if (snap.lines.length === 0 || !snap.restaurant)
    throw new AppError("CART_EMPTY", "The cart is empty.", "Add dishes with add_to_cart first.");
  if (!snap.restaurantOpen)
    throw new AppError(
      "RESTAURANT_CLOSED",
      `${snap.restaurant.name} is closed and cannot take orders right now.`,
      "Tell the user it closed. Offer to rebuild the order from an open restaurant (search_restaurants).",
      { restaurant_id: snap.restaurant.id },
    );
  const bad = snap.lines.find((l) => !l.safe);
  if (bad) throwForReasons(bad.name, bad.reasons);
}

export async function previewOrder(s: Services, user: UserRow): Promise<PreviewOut> {
  const snap = await cartSnapshot(s, s.db, user);
  assertOrderable(snap);
  const view = cartView(user, snap);
  const now = s.clock.now();
  const warnings: PreviewOut["warnings"] = [];
  const overshoot = Math.max(0, snap.totalInr - snap.budgetInr);
  const highValue = snap.totalInr > RULES.HIGH_VALUE_THRESHOLD_INR;
  if (overshoot > 0)
    warnings.push({
      code: "OVER_BUDGET",
      message: `Total ₹${snap.totalInr} is ₹${overshoot} over the ₹${snap.budgetInr} budget. Tell the user and get a fresh yes, or suggest cheaper dishes.`,
    });
  if (highValue)
    warnings.push({
      code: "HIGH_VALUE",
      message: `Total ₹${snap.totalInr} is above ₹${RULES.HIGH_VALUE_THRESHOLD_INR}. The user must confirm this exact amount a second time; then call place_order with acknowledge_high_value = true.`,
    });
  const maxEta = snap.cart?.maxEtaMinutes;
  if (maxEta != null && snap.etaMinutes != null && snap.etaMinutes > maxEta)
    warnings.push({ code: "ETA_EXCEEDED", message: `Estimated delivery is ${snap.etaMinutes} min, over the ${maxEta}-minute limit.` });
  const spiceMax = snap.cart?.spiceMax;
  if (spiceMax != null)
    for (const l of snap.lines.filter((x) => x.spiceLevel > spiceMax))
      warnings.push({ code: "SPICE_MISMATCH", message: `${l.name} is spice ${l.spiceLevel}/5, above the stated limit of ${spiceMax}.` });

  const id = randomId("cnf");
  const expiresAt = new Date(now.getTime() + s.env.CONFIRMATION_TTL_SECONDS * 1000);
  await s.db.insert(orderPreviews).values({
    id,
    userId: user.id,
    cartHash: snap.hash,
    snapshot: { cart: view, address: snap.address, eta_minutes: snap.etaMinutes },
    totalInr: snap.totalInr,
    highValue,
    createdAt: now,
    expiresAt,
  });

  return {
    confirmation_id: id,
    expires_at: expiresAt.toISOString(),
    cart: view,
    address: { text: snap.address, city: snap.city },
    eta_minutes: snap.etaMinutes ?? 0,
    warnings,
    over_budget: overshoot > 0,
    budget_inr: snap.budgetInr,
    budget_overshoot_inr: overshoot,
    high_value: highValue,
    requires_high_value_ack: highValue,
    high_value_threshold_inr: RULES.HIGH_VALUE_THRESHOLD_INR,
  };
}

export async function placeOrder(s: Services, user: UserRow, input: PlaceIn): Promise<PlaceOut> {
  const cid = typeof input.confirmation_id === "string" ? input.confirmation_id.trim() : "";
  if (!cid)
    throw new AppError(
      "CONFIRMATION_REQUIRED",
      "place_order needs the confirmation_id from preview_order.",
      "Call preview_order, show the preview to the user, wait for an explicit yes, then call place_order with its confirmation_id.",
    );
  // Scoped by user: another user's id is indistinguishable from a random one.
  const [pv] = await s.db
    .select()
    .from(orderPreviews)
    .where(and(eq(orderPreviews.id, cid), eq(orderPreviews.userId, user.id)))
    .limit(1);
  if (!pv)
    throw new AppError("CONFIRMATION_INVALID", "That confirmation id is not valid.", "Call preview_order to get a fresh confirmation_id, and confirm with the user.");

  if (pv.usedAt && pv.orderId) {
    const original = await getOrderRow(s.db, user.id, pv.orderId);
    if (original) return { order: await orderView(s, original), idempotent_replay: true };
  }
  const now = s.clock.now();
  if (pv.expiresAt.getTime() <= now.getTime())
    throw new AppError(
      "CONFIRMATION_EXPIRED",
      "That confirmation expired.",
      "Call preview_order again, show the user the new preview, and get a fresh yes.",
      { expired_at: pv.expiresAt.toISOString() },
    );
  if (pv.highValue && input.acknowledge_high_value !== true)
    throw new AppError(
      "HIGH_VALUE_ACK_REQUIRED",
      `The total ₹${pv.totalInr} is above ₹${RULES.HIGH_VALUE_THRESHOLD_INR} and needs a second explicit confirmation.`,
      `Ask the user to confirm ₹${pv.totalInr} again. Only after a clear yes, call place_order with acknowledge_high_value = true.`,
      { total_inr: pv.totalInr },
    );

  const snap = await cartSnapshot(s, s.db, user);
  if (snap.hash !== pv.cartHash)
    throw new AppError(
      "CONFIRMATION_STALE",
      "The cart changed after this preview.",
      "Call preview_order again and show the user the updated preview before placing.",
    );
  assertOrderable(snap); // re-validates open status, allergens and diet at placement time

  const orderId = randomId("ord", 12);
  const placed = await s.db.transaction(async (tx) => {
    // Claim the confirmation atomically; a concurrent replay loses here and returns the original.
    const claimed = await tx
      .update(orderPreviews)
      .set({ usedAt: now, orderId })
      .where(and(eq(orderPreviews.id, cid), eq(orderPreviews.userId, user.id), isNull(orderPreviews.usedAt)))
      .returning({ id: orderPreviews.id });
    if (claimed.length === 0) return null;
    await tx.insert(orders).values({
      id: orderId,
      userId: user.id,
      confirmationId: cid,
      restaurantId: snap.restaurant!.id,
      restaurantName: snap.restaurant!.name,
      addressText: snap.address,
      city: snap.city,
      lat: snap.lat,
      lng: snap.lng,
      subtotalInr: snap.subtotalInr,
      deliveryFeeInr: snap.deliveryFeeInr,
      totalInr: snap.totalInr,
      prepMinutes: snap.prepMinutes,
      travelMinutes: snap.travelMinutes,
      etaMinutes: snap.etaMinutes ?? snap.prepMinutes + snap.travelMinutes,
      simSpeed: s.env.SIM_SPEED,
      simAcceptSeconds: s.env.SIM_ACCEPT_SECONDS,
      simStartPrepSeconds: s.env.SIM_START_PREP_SECONDS,
      placedAt: now,
    });
    // scope-ok: child rows of the order created in this transaction for this user
    await tx.insert(orderItems).values(
      snap.lines.map((l) => ({
        orderId,
        dishId: l.dishId,
        name: l.name,
        unitPriceInr: l.unitPriceInr,
        quantity: l.quantity,
        lineTotalInr: l.lineTotalInr,
        vegType: l.vegType,
        allergens: l.allergens,
      })),
    );
    // scope-ok: event row of the order created in this transaction for this user
    await tx.insert(orderEvents).values({ orderId, status: "PLACED", at: now }).onConflictDoNothing();
    await tx.delete(cartItems).where(eq(cartItems.userId, user.id));
    await tx.delete(carts).where(eq(carts.userId, user.id));
    return orderId;
  });

  const finalId = placed ?? (await s.db.select({ o: orderPreviews.orderId }).from(orderPreviews).where(and(eq(orderPreviews.id, cid), eq(orderPreviews.userId, user.id))))[0]?.o;
  const row = finalId ? await getOrderRow(s.db, user.id, finalId) : null;
  if (!row) throw new AppError("INTERNAL", "Order placement failed.", "Try preview_order again.");
  return { order: await orderView(s, row), idempotent_replay: placed === null };
}

/** Scoped by user. Another user's order is reported as not found (no existence leak). */
export async function getOrderRow(db: DbOrTx, userId: string, orderId: string): Promise<OrderRow | null> {
  const [o] = await db.select().from(orders).where(and(eq(orders.id, orderId), eq(orders.userId, userId))).limit(1);
  return o ?? null;
}

const notFound = (id: string) =>
  new AppError("ORDER_NOT_FOUND", `No order "${id}" for this user.`, "Use an order id returned by place_order, or call track_order with no id for the latest order.");

export async function orderView(s: Services, o: OrderRow): Promise<OrderOut> {
  const now = s.clock.now();
  // scope-ok: `o` was loaded with a user scope by every caller
  const items = await s.db.select().from(orderItems).where(eq(orderItems.orderId, o.id)).orderBy(orderItems.dishId);
  const status = statusAt(o, now);
  await settleOrder(s, o, status);
  return {
    id: o.id,
    status,
    restaurant: { id: o.restaurantId, name: o.restaurantName },
    items: items.map((i) => ({
      dish_id: i.dishId,
      name: i.name,
      quantity: i.quantity,
      unit_price_inr: i.unitPriceInr,
      line_total_inr: i.lineTotalInr,
    })),
    subtotal_inr: o.subtotalInr,
    delivery_fee_inr: o.deliveryFeeInr,
    total_inr: o.totalInr,
    address: o.addressText,
    placed_at: o.placedAt.toISOString(),
    eta_minutes: o.etaMinutes,
    estimated_delivery_at: timeline({ ...o, cancelledAt: null }, now).at(-1)!.at,
    timeline: timeline(o, now),
    cancellable: CANCELLABLE.includes(status),
    cancel_reason: o.cancelReason,
  };
}

/**
 * Writes order_events for stages reached so far and, once delivered, updates preference memory.
 * Idempotent; called by reads and by the background tick.
 */
export async function settleOrder(s: Services, o: OrderRow, status = statusAt(o, s.clock.now())) {
  const tl = timeline(o, s.clock.now()).filter((e) => e.reached);
  if (tl.length)
    // scope-ok: events of an order already loaded with a user scope (or by the system tick)
    await s.db
      .insert(orderEvents)
      .values(tl.map((e) => ({ orderId: o.id, status: e.status, at: new Date(e.at) })))
      .onConflictDoNothing();
  if (status === "DELIVERED" && !o.statsRecordedAt) {
    await s.db.transaction(async (tx) => {
      const mark = await tx
        .update(orders)
        .set({ statsRecordedAt: s.clock.now() })
        .where(and(eq(orders.id, o.id), eq(orders.userId, o.userId), isNull(orders.statsRecordedAt)))
        .returning({ id: orders.id });
      if (mark.length === 0) return;
      // scope-ok: items of the order claimed above (scoped by its owner)
      const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, o.id));
      for (const i of items)
        await tx
          .insert(userDishStats)
          .values({ userId: o.userId, dishId: i.dishId, restaurantId: o.restaurantId, orderCount: 1, totalQuantity: i.quantity, lastOrderedAt: o.placedAt })
          .onConflictDoUpdate({
            target: [userDishStats.userId, userDishStats.dishId],
            set: {
              orderCount: sql`${userDishStats.orderCount} + 1`,
              totalQuantity: sql`${userDishStats.totalQuantity} + ${i.quantity}`,
              lastOrderedAt: o.placedAt,
            },
          });
    });
  }
}

export async function getOrder(s: Services, user: UserRow, orderId: string) {
  const o = await getOrderRow(s.db, user.id, String(orderId ?? "").trim());
  if (!o) throw notFound(orderId);
  return { order: await orderView(s, o) };
}

export async function trackOrder(s: Services, user: UserRow, orderId?: string) {
  if (orderId) return getOrder(s, user, orderId);
  const [o] = await s.db.select().from(orders).where(eq(orders.userId, user.id)).orderBy(desc(orders.placedAt)).limit(1);
  if (!o) throw new AppError("ORDER_NOT_FOUND", "This user has no orders yet.", "Place an order first (preview_order, then place_order).");
  return { order: await orderView(s, o) };
}

export async function listOrders(s: Services, user: UserRow, limit = 20) {
  const rows = await s.db.select().from(orders).where(eq(orders.userId, user.id)).orderBy(desc(orders.placedAt)).limit(Math.min(50, limit));
  return { orders: await Promise.all(rows.map((o) => orderView(s, o))) };
}

export async function cancelOrder(s: Services, user: UserRow, orderId: string, reason?: string) {
  const o = await getOrderRow(s.db, user.id, String(orderId ?? "").trim());
  if (!o) throw notFound(orderId);
  const now = s.clock.now();
  const status = statusAt(o, now);
  if (status === "CANCELLED") return { order: await orderView(s, o) };
  if (!CANCELLABLE.includes(status))
    throw new AppError(
      "CANNOT_CANCEL",
      `The order is already ${status.replaceAll("_", " ").toLowerCase()} and can no longer be cancelled.`,
      "Tell the user the current status; orders can be cancelled only while PLACED or ACCEPTED.",
      { status },
    );
  const cleanReason = (reason ?? "Cancelled by customer").replace(/[\u0000-\u001F]/g, "").slice(0, 200);
  await s.db
    .update(orders)
    .set({ cancelledAt: now, cancelReason: cleanReason })
    .where(and(eq(orders.id, o.id), eq(orders.userId, user.id), isNull(orders.cancelledAt)));
  // scope-ok: event of the order loaded with a user scope above
  await s.db.insert(orderEvents).values({ orderId: o.id, status: "CANCELLED", at: now }).onConflictDoNothing();
  return { order: await orderView(s, (await getOrderRow(s.db, user.id, o.id))!) };
}

/** Background tick: settle recent non-terminal orders (events + preference memory). */
export async function tickOrders(s: Services) {
  const since = new Date(s.clock.now().getTime() - 6 * 3600_000);
  // scope-ok: system background job; settles every recent order, returns nothing to any user
  const rows = await s.db
    .select()
    .from(orders)
    .where(and(gt(orders.placedAt, since), isNull(orders.cancelledAt), isNull(orders.statsRecordedAt)))
    .limit(200);
  for (const o of rows) await settleOrder(s, o);
  return rows.length;
}

