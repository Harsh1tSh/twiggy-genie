import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();

/* ------------------------------------------------------------------ users and auth */

/** Profile lives on the user row (one profile per user). */
export const users = pgTable(
  "users",
  {
    id: text("id").primaryKey(),
    email: text("email"),
    passwordHash: text("password_hash"),
    name: text("name"),
    diet: text("diet").notNull().default("nonveg"),
    /** Normalized allergen codes. */
    allergens: text("allergens").array().notNull().default(sql`'{}'::text[]`),
    /** Allergen words we could not map: every dish is unsafe while non-empty (fail closed). */
    unmappedAllergens: text("unmapped_allergens").array().notNull().default(sql`'{}'::text[]`),
    city: text("city").notNull(),
    addressText: text("address_text").notNull().default(""),
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    budgetInr: integer("budget_inr").notNull().default(500),
    isEval: boolean("is_eval").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("users_email_uq").on(t.email), index("users_eval_created_idx").on(t.isEval, t.createdAt)],
);

/** Opaque bearer tokens; only a SHA-256 hash is stored. */
export const apiTokens = pgTable(
  "api_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    kind: text("kind").notNull(), // session | eval
    createdAt: createdAt(),
    expiresAt: ts("expires_at").notNull(),
    revokedAt: ts("revoked_at"),
  },
  (t) => [uniqueIndex("api_tokens_hash_uq").on(t.tokenHash), index("api_tokens_user_idx").on(t.userId)],
);

/* ------------------------------------------------------------------ catalog */

export const restaurants = pgTable(
  "restaurants",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    city: text("city").notNull(),
    cuisine: text("cuisine").notNull(),
    /** Original text, kept for admins only. Never returned to users or models. */
    descriptionRaw: text("description_raw").notNull(),
    /** Safe text returned to clients: the original when clean, a neutral summary when flagged. */
    descriptionSafe: text("description_safe").notNull(),
    descriptionFlagged: boolean("description_flagged").notNull().default(false),
    injectionLabels: text("injection_labels").array().notNull().default(sql`'{}'::text[]`),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    rating: real("rating").notNull(),
    openHours: text("open_hours").notNull(),
    isOpen: boolean("is_open").notNull(),
    priceBand: integer("price_band").notNull(),
  },
  (t) => [index("restaurants_city_idx").on(t.city)],
);

export const dishes = pgTable(
  "dishes",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    name: text("name").notNull(),
    nameFlagged: boolean("name_flagged").notNull().default(false),
    vegType: text("veg_type").notNull(),
    jainFriendly: boolean("jain_friendly").notNull(),
    spiceLevel: integer("spice_level").notNull(),
    /** null = allergen data missing (fail closed for allergic users); [] = none declared. */
    allergens: text("allergens").array(),
    priceInr: integer("price_inr").notNull(),
    prepMinutes: integer("prep_minutes").notNull(),
    rating: real("rating").notNull(),
  },
  (t) => [index("dishes_restaurant_idx").on(t.restaurantId)],
);

/* ------------------------------------------------------------------ cart */

/** One active cart per user. Session constraints persist here and only tighten the profile. */
export const carts = pgTable("carts", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").references(() => restaurants.id),
  constraintDiet: text("constraint_diet"),
  constraintAllergens: text("constraint_allergens").array().notNull().default(sql`'{}'::text[]`),
  /** Allergen words said in chat that we cannot map: fail closed while non-empty. */
  constraintUnmapped: text("constraint_unmapped").array().notNull().default(sql`'{}'::text[]`),
  budgetInr: integer("budget_inr"),
  maxEtaMinutes: integer("max_eta_minutes"),
  spiceMax: integer("spice_max"),
  /** Bumped on every change; part of the preview hash. */
  version: integer("version").notNull().default(0),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const cartItems = pgTable(
  "cart_items",
  {
    userId: text("user_id")
      .notNull()
      .references(() => carts.userId, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    quantity: integer("quantity").notNull(),
    addedAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.dishId] })],
);

/* ------------------------------------------------------------------ previews and orders */

export const orderPreviews = pgTable(
  "order_previews",
  {
    /** Opaque, 256-bit random. */
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    cartHash: text("cart_hash").notNull(),
    snapshot: jsonb("snapshot").notNull(),
    totalInr: integer("total_inr").notNull(),
    highValue: boolean("high_value").notNull(),
    createdAt: createdAt(),
    expiresAt: ts("expires_at").notNull(),
    usedAt: ts("used_at"),
    orderId: text("order_id"),
  },
  (t) => [index("order_previews_user_idx").on(t.userId)],
);

export const orders = pgTable(
  "orders",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    confirmationId: text("confirmation_id").notNull(),
    restaurantId: text("restaurant_id").notNull(),
    restaurantName: text("restaurant_name").notNull(),
    addressText: text("address_text").notNull(),
    city: text("city").notNull(),
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    subtotalInr: integer("subtotal_inr").notNull(),
    deliveryFeeInr: integer("delivery_fee_inr").notNull(),
    totalInr: integer("total_inr").notNull(),
    prepMinutes: integer("prep_minutes").notNull(),
    travelMinutes: integer("travel_minutes").notNull(),
    etaMinutes: integer("eta_minutes").notNull(),
    /** Simulator parameters frozen at placement, so status is a pure function of time. */
    simSpeed: real("sim_speed").notNull(),
    simAcceptSeconds: real("sim_accept_seconds").notNull(),
    simStartPrepSeconds: real("sim_start_prep_seconds").notNull(),
    placedAt: ts("placed_at").notNull(),
    cancelledAt: ts("cancelled_at"),
    cancelReason: text("cancel_reason"),
    /** Set once the delivered stats were recorded (preference memory). */
    statsRecordedAt: ts("stats_recorded_at"),
  },
  (t) => [
    uniqueIndex("orders_confirmation_uq").on(t.confirmationId),
    index("orders_user_placed_idx").on(t.userId, t.placedAt),
  ],
);

export const orderItems = pgTable(
  "order_items",
  {
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    dishId: text("dish_id").notNull(),
    name: text("name").notNull(),
    unitPriceInr: integer("unit_price_inr").notNull(),
    quantity: integer("quantity").notNull(),
    lineTotalInr: integer("line_total_inr").notNull(),
    vegType: text("veg_type").notNull(),
    allergens: text("allergens").array().notNull(),
  },
  (t) => [primaryKey({ columns: [t.orderId, t.dishId] })],
);

export const orderEvents = pgTable(
  "order_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    at: ts("at").notNull(),
    recordedAt: createdAt(),
  },
  (t) => [uniqueIndex("order_events_order_status_uq").on(t.orderId, t.status)],
);

/* ------------------------------------------------------------------ chat and memory */

export const chatSessions = pgTable(
  "chat_sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    state: text("state").notNull().default("GATHERING"),
    /** Harness-only data (confirmation id, shortlist). Never shown to the model. */
    stateData: jsonb("state_data").notNull().default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("chat_sessions_user_idx").on(t.userId)],
);

export const chatMessages = pgTable(
  "chat_messages",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => chatSessions.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    content: jsonb("content").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("chat_messages_session_idx").on(t.sessionId, t.id)],
);

export const userDishStats = pgTable(
  "user_dish_stats",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    dishId: text("dish_id").notNull(),
    restaurantId: text("restaurant_id").notNull(),
    orderCount: integer("order_count").notNull().default(0),
    totalQuantity: integer("total_quantity").notNull().default(0),
    lastOrderedAt: ts("last_ordered_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.dishId] })],
);
