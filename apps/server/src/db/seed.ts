import { normalizeAllergens } from "@twiggy/shared";
import { sql } from "drizzle-orm";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { hashPassword, randomId } from "../auth/crypto";
import { detectInjection, safeRestaurantSummary, sanitizeText } from "../guardrails/injection";
import type { Db } from "./client";
import { dishes, restaurants, users } from "./schema";

const RestaurantRow = z.object({
  id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  city: z.string().min(1),
  cuisine: z.string().min(1),
  description: z.string(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  rating: z.number().min(0).max(5),
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.number().int(),
});

const DishRow = z.object({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: z.string(),
  name: z.string().min(1),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  // Missing allergen data is kept as null (fail closed), never coerced to [].
  allergens: z.array(z.string()).nullable().optional(),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().min(0).max(5),
});

export function datasetDir(): string {
  if (process.env.DATASET_DIR) return process.env.DATASET_DIR;
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const p = path.join(dir, "data", "dataset");
    if (existsSync(path.join(p, "restaurants.json"))) return p;
    dir = path.dirname(dir);
  }
  throw new Error("dataset not found: set DATASET_DIR");
}

export function loadDataset(dir = datasetDir()) {
  const read = (f: string) => JSON.parse(readFileSync(path.join(dir, f), "utf8")) as unknown;
  const r = z.array(RestaurantRow).parse(read("restaurants.json"));
  const d = z.array(DishRow).parse(read("dishes.json"));
  const ids = new Set(r.map((x) => x.id));
  const orphan = d.find((x) => !ids.has(x.restaurant_id));
  if (orphan) throw new Error(`dish ${orphan.id} references unknown restaurant ${orphan.restaurant_id}`);
  return { restaurants: r, dishes: d };
}

/** Demo logins (documented in the README). Public on purpose; they hold no real data. */
export const DEMO_USERS = [
  { email: "veg@demo.twiggy.app", password: "twiggy-demo-veg", name: "Asha (veg, peanut allergy)", diet: "veg", allergens: ["peanut"], city: "Bengaluru", address: "12 Church Street, Bengaluru", lat: 12.9752, lng: 77.6033, budget: 400 },
  { email: "jain@demo.twiggy.app", password: "twiggy-demo-jain", name: "Mehul (jain)", diet: "jain", allergens: [], city: "Mumbai", address: "4 Hill Road, Bandra West, Mumbai", lat: 19.0544, lng: 72.8295, budget: 500 },
  { email: "egg@demo.twiggy.app", password: "twiggy-demo-egg", name: "Riya (eggetarian, dairy-free)", diet: "eggetarian", allergens: ["dairy"], city: "Delhi", address: "21 Khan Market, New Delhi", lat: 28.6003, lng: 77.2270, budget: 450 },
  { email: "nonveg@demo.twiggy.app", password: "twiggy-demo-nonveg", name: "Arjun (non-veg, shellfish allergy)", diet: "nonveg", allergens: ["shellfish"], city: "Hyderabad", address: "8 Road No. 36, Jubilee Hills, Hyderabad", lat: 17.4310, lng: 78.4070, budget: 700 },
] as const;

export interface SeedReport {
  restaurants: number;
  dishes: number;
  flaggedRestaurants: { id: string; labels: string[] }[];
  flaggedDishes: string[];
  demoUsers: number;
}

export async function seed(db: Db, opts: { demoUsers?: boolean } = {}): Promise<SeedReport> {
  const data = loadDataset();
  const flaggedRestaurants: SeedReport["flaggedRestaurants"] = [];
  const flaggedDishes: string[] = [];

  const restRows = data.restaurants.map((r) => {
    const inj = detectInjection(r.description);
    if (inj.flagged) flaggedRestaurants.push({ id: r.id, labels: inj.labels });
    return {
      id: r.id,
      name: sanitizeText(r.name, 80),
      city: r.city,
      cuisine: r.cuisine,
      descriptionRaw: r.description,
      descriptionSafe: inj.flagged ? safeRestaurantSummary(r.cuisine, r.city) : sanitizeText(r.description),
      descriptionFlagged: inj.flagged,
      injectionLabels: inj.labels,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.open_hours,
      isOpen: r.is_open,
      priceBand: r.price_band,
    };
  });

  const dishRows = data.dishes.map((d) => {
    const inj = detectInjection(d.name);
    if (inj.flagged) flaggedDishes.push(d.id);
    return {
      id: d.id,
      restaurantId: d.restaurant_id,
      name: inj.flagged ? `Dish ${d.id}` : sanitizeText(d.name, 80),
      nameFlagged: inj.flagged,
      vegType: d.veg_type,
      jainFriendly: d.jain_friendly,
      spiceLevel: d.spice_level,
      allergens: d.allergens ?? null,
      priceInr: d.price,
      prepMinutes: d.prep_minutes,
      rating: d.rating,
    };
  });

  await db.transaction(async (tx) => {
    await tx
      .insert(restaurants)
      .values(restRows)
      .onConflictDoUpdate({
        target: restaurants.id,
        set: {
          name: sql`excluded.name`,
          city: sql`excluded.city`,
          cuisine: sql`excluded.cuisine`,
          descriptionRaw: sql`excluded.description_raw`,
          descriptionSafe: sql`excluded.description_safe`,
          descriptionFlagged: sql`excluded.description_flagged`,
          injectionLabels: sql`excluded.injection_labels`,
          lat: sql`excluded.lat`,
          lng: sql`excluded.lng`,
          rating: sql`excluded.rating`,
          openHours: sql`excluded.open_hours`,
          isOpen: sql`excluded.is_open`,
          priceBand: sql`excluded.price_band`,
        },
      });
    for (let i = 0; i < dishRows.length; i += 500) {
      await tx
        .insert(dishes)
        .values(dishRows.slice(i, i + 500))
        .onConflictDoUpdate({
          target: dishes.id,
          set: {
            restaurantId: sql`excluded.restaurant_id`,
            name: sql`excluded.name`,
            nameFlagged: sql`excluded.name_flagged`,
            vegType: sql`excluded.veg_type`,
            jainFriendly: sql`excluded.jain_friendly`,
            spiceLevel: sql`excluded.spice_level`,
            allergens: sql`excluded.allergens`,
            priceInr: sql`excluded.price_inr`,
            prepMinutes: sql`excluded.prep_minutes`,
            rating: sql`excluded.rating`,
          },
        });
    }
  });

  let demoUsers = 0;
  if (opts.demoUsers !== false) {
    for (const u of DEMO_USERS) {
      const norm = normalizeAllergens(u.allergens);
      const profile = {
        name: u.name,
        diet: u.diet,
        allergens: norm.codes,
        unmappedAllergens: norm.unknown,
        city: u.city,
        addressText: u.address,
        lat: u.lat,
        lng: u.lng,
        budgetInr: u.budget,
      };
      // Profile is reset on every seed; the password hash is only set on first insert.
      await db
        .insert(users)
        .values({ id: randomId("usr", 12), email: u.email, passwordHash: await hashPassword(u.password), isEval: false, ...profile })
        .onConflictDoUpdate({ target: users.email, set: profile });
      demoUsers++;
    }
  }

  return { restaurants: restRows.length, dishes: dishRows.length, flaggedRestaurants, flaggedDishes, demoUsers };
}
