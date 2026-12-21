import { type Allergen, type Diet, type Profile, isAllergen, normalizeDiet } from "@twiggy/shared";
import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "../db/client";
import { users } from "../db/schema";
import type { LatLng } from "../geo/eta";
import { effectiveContext, type SafetyContext } from "../guardrails/dish";

export type UserRow = typeof users.$inferSelect;

export interface CartConstraintRow {
  constraintDiet: string | null;
  constraintAllergens: string[];
  constraintUnmapped: string[];
}

export function profileDiet(u: UserRow): Diet {
  // Unknown stored diet fails closed to the strictest diet.
  return normalizeDiet(u.diet) ?? "jain";
}

export function profileAllergens(u: UserRow): Allergen[] {
  return u.allergens.filter(isAllergen);
}

/** Profile tightened by session constraints persisted on the cart. */
export function safetyContextFor(u: UserRow, cart?: CartConstraintRow | null, extra?: Partial<SafetyContext>): SafetyContext {
  const base = effectiveContext(
    { diet: profileDiet(u), allergens: profileAllergens(u), unmappedAllergens: u.unmappedAllergens },
    cart
      ? {
          diet: cart.constraintDiet ? normalizeDiet(cart.constraintDiet) : null,
          allergens: cart.constraintAllergens.filter(isAllergen),
          unmappedAllergens: cart.constraintUnmapped,
        }
      : null,
  );
  return extra ? effectiveContext(base, { diet: extra.diet ?? null, allergens: extra.allergens ?? [], unmappedAllergens: extra.unmappedAllergens ?? [] }) : base;
}

/** User coordinates, else the city centre computed from that city's restaurants. */
export function userLocation(u: UserRow, centres: Map<string, LatLng>): LatLng {
  if (u.lat != null && u.lng != null) return { lat: u.lat, lng: u.lng };
  return centres.get(u.city) ?? centres.values().next().value ?? { lat: 12.97, lng: 77.59 };
}

export function addressLabel(u: UserRow): string {
  return u.addressText?.trim() ? u.addressText.trim() : `${u.city} (city centre)`;
}

export function toProfile(u: UserRow): Profile {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    diet: profileDiet(u),
    allergens: profileAllergens(u),
    unmapped_allergens: u.unmappedAllergens,
    city: u.city,
    address_text: u.addressText,
    lat: u.lat,
    lng: u.lng,
    budget_inr: u.budgetInr,
    is_eval: u.isEval,
  };
}

export async function getUser(db: DbOrTx, userId: string): Promise<UserRow | null> {
  const [u] = await db.select().from(users).where(and(eq(users.id, userId))).limit(1);
  return u ?? null;
}
