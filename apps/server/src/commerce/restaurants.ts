import {
  type Allergen,
  type Diet,
  type DishOut,
  normalizeAllergens,
  normalizeCity,
  stricterDiet,
} from "@twiggy/shared";
import type { z } from "zod";
import type { GetMenuInput, GetMenuOutput, SearchRestaurantsInput, SearchRestaurantsOutput } from "@twiggy/shared";
import { RULES } from "../config";
import { etaMinutes, haversineKm, type LatLng, travelMinutes } from "../geo/eta";
import { isRestaurantOpen } from "../geo/hours";
import { type SafetyContext, evaluateDish } from "../guardrails/dish";
import type { DishRow, RestaurantRow } from "./catalog";
import { AppError } from "./errors";
import { getCartRow } from "./cart";
import { safetyContextFor, type UserRow, userLocation } from "./profile";
import type { Services } from "./services";

type SearchIn = z.infer<typeof SearchRestaurantsInput>;
type SearchOut = z.infer<typeof SearchRestaurantsOutput>;
type MenuIn = z.infer<typeof GetMenuInput>;
type MenuOut = z.infer<typeof GetMenuOutput>;

const STOPWORDS = new Set(
  "a an the some something anything me i im i'm we us my our want wants need get give order ordering please pls for with without under below within less than in on at of to and or from that this it is are be food dish dishes meal nice good tasty yummy great best light heavy lunch dinner breakfast snack snacks quick fast arrives arrive arriving minutes minute mins min rs inr rupees budget cheap cheaper cheapest no not allergic allergy allergies free today tonight now one two three four five six seven eight nine ten people person persons office team party group surprise whatever they recommend recommends from also just only veg vegetarian nonveg non jain eggetarian spicy spice hot mild".split(
    " ",
  ),
);

/** Turns free text into match tokens and implied filters. */
export function parseQuery(q: string | undefined) {
  const text = (q ?? "").toLowerCase();
  const implied: { spiceMin?: number; vegOnly?: boolean; jainOnly?: boolean } = {};
  if (/\b(spicy|hot|teekha|tikha)\b/.test(text)) implied.spiceMin = RULES.SPICY_MIN_LEVEL;
  if (/\bjain\b/.test(text)) implied.jainOnly = true;
  else if (/\b(veg|vegetarian)\b/.test(text) && !/\bnon[\s-]?veg/.test(text)) implied.vegOnly = true;
  const tokens = text
    .replace(/₹?\d+/g, " ")
    .split(/[^a-z]+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    .map((t) => (t === "sweet" || t === "sweets" || t === "desert" ? "dessert" : t))
    .map((t) => (t.length > 4 && t.endsWith("s") ? t.slice(0, -1) : t));
  return { tokens: [...new Set(tokens)], implied };
}

function matchScore(tokens: string[], hay: string): number {
  if (tokens.length === 0) return 0;
  const words = hay.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  let score = 0;
  for (const t of tokens) {
    if (words.some((w) => w === t || w.startsWith(t) || (t.length >= 4 && t.startsWith(w) && w.length >= 4))) score++;
  }
  return score;
}

export interface DishContext {
  ctx: SafetyContext;
  loc: LatLng;
}

export function dishView(d: DishRow, r: RestaurantRow, dc: DishContext, km?: number): DishOut {
  const v = evaluateDish(
    { name: d.name, vegType: d.vegType, jainFriendly: d.jainFriendly, allergens: d.allergens, spiceLevel: d.spiceLevel, cuisine: r.cuisine },
    dc.ctx,
  );
  const dist = km ?? haversineKm(dc.loc, r);
  return {
    id: d.id,
    restaurant_id: d.restaurantId,
    name: d.name,
    veg_type: v.effectiveVegType,
    jain_friendly: d.jainFriendly,
    spice_level: d.spiceLevel,
    allergens: v.effectiveAllergens,
    price_inr: d.priceInr,
    prep_minutes: d.prepMinutes,
    rating: d.rating,
    eta_minutes: etaMinutes(d.prepMinutes, dist),
    safe_for_you: v.safe,
    blocked_reasons: v.reasons,
    warnings: v.warnings,
  };
}

export function restaurantView(r: RestaurantRow, loc: LatLng, medianPrep: number, open: boolean) {
  const km = haversineKm(loc, r);
  return {
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    rating: r.rating,
    price_band: r.priceBand,
    open_hours: r.openHours,
    is_open: open,
    distance_km: Math.round(km * 10) / 10,
    eta_minutes: medianPrep + travelMinutes(km),
    description: { text: r.descriptionSafe, untrusted: true as const, flagged: r.descriptionFlagged },
  };
}

function tighten(ctx: SafetyContext, extra: { diet?: Diet; allergens?: readonly string[] }): SafetyContext {
  const n = normalizeAllergens(extra.allergens ?? []);
  return {
    diet: stricterDiet(ctx.diet, extra.diet),
    allergens: [...new Set<Allergen>([...ctx.allergens, ...n.codes])].sort(),
    unmappedAllergens: [...new Set([...ctx.unmappedAllergens, ...n.unknown])].sort(),
  };
}

const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);

export async function searchRestaurants(s: Services, user: UserRow, input: SearchIn): Promise<SearchOut> {
  const cat = await s.catalog.get();
  const cart = await getCartRow(s.db, user.id);
  const { tokens, implied } = parseQuery(input.query);
  const notes: string[] = [];

  const jainOnly = input.jain_only ?? implied.jainOnly;
  const vegOnly = input.veg_only ?? implied.vegOnly;
  let ctx = safetyContextFor(user, cart);
  ctx = tighten(ctx, { diet: jainOnly ? "jain" : vegOnly ? "veg" : undefined, allergens: input.exclude_allergens });

  let city = user.city;
  if (input.city) {
    const c = normalizeCity(input.city);
    if (c) city = c;
    else notes.push(`We don't deliver in "${input.city}" yet; showing ${user.city}.`);
  }
  const cuisineFilter = input.cuisine?.trim().toLowerCase();
  const maxPrice = num(input.max_price);
  const minRating = num(input.min_rating);
  const maxEta = num(input.max_eta_minutes);
  const spiceMin = num(input.spice_min) ?? implied.spiceMin;
  const spiceMax = num(input.spice_max);
  const limit = Math.min(20, Math.max(1, Math.floor(num(input.limit) ?? 8)));
  const loc = city === user.city ? userLocation(user, cat.cityCentres) : (cat.cityCentres.get(city) ?? userLocation(user, cat.cityCentres));
  const now = s.clock.now();

  let closedExcluded = 0;
  let blockedTotal = 0;
  const results: (SearchOut["restaurants"][number] & { _score: number; _minPrice: number })[] = [];

  for (const r of cat.restaurants) {
    if (r.city !== city) continue;
    if (cuisineFilter && !r.cuisine.toLowerCase().includes(cuisineFilter.replace(/s$/, ""))) continue;
    if (minRating !== undefined && r.rating < minRating) continue;
    const open = isRestaurantOpen(r, now, s.env.ENFORCE_OPEN_HOURS);
    const km = haversineKm(loc, r);
    const restScore = matchScore(tokens, `${r.name} ${r.cuisine}`);

    const safe: { d: DishOut; score: number }[] = [];
    let blocked = 0;
    for (const d of cat.dishesByRestaurant.get(r.id) ?? []) {
      const score = Math.max(restScore, matchScore(tokens, d.name));
      if (tokens.length > 0 && score === 0) continue;
      if (maxPrice !== undefined && d.priceInr > maxPrice) continue;
      if (spiceMin !== undefined && d.spiceLevel < spiceMin) continue;
      if (spiceMax !== undefined && d.spiceLevel > spiceMax) continue;
      const view = dishView(d, r, { ctx, loc }, km);
      if (maxEta !== undefined && view.eta_minutes > maxEta) continue;
      if (view.safe_for_you) safe.push({ d: view, score });
      else blocked++;
    }
    if (safe.length === 0 && blocked === 0) continue;
    if (!open && !input.include_closed) {
      if (safe.length > 0) closedExcluded++;
      continue;
    }
    blockedTotal += blocked;
    if (safe.length === 0) continue; // hide restaurants with nothing safe for this user
    safe.sort((a, b) => b.score - a.score || b.d.rating - a.d.rating || a.d.price_inr - b.d.price_inr);
    const best = safe[0]!.score;
    results.push({
      ...restaurantView(r, loc, cat.medianPrep.get(r.id) ?? 20, open),
      top_safe_dishes: safe.slice(0, 3).map(({ d }) => ({
        id: d.id,
        name: d.name,
        veg_type: d.veg_type,
        spice_level: d.spice_level,
        allergens: d.allergens,
        price_inr: d.price_inr,
        eta_minutes: d.eta_minutes,
      })),
      safe_matching_dishes: safe.length,
      blocked_matching_dishes: blocked,
      _score: best,
      _minPrice: Math.min(...safe.map((x) => x.d.price_inr)),
    });
  }

  const sort = input.sort ?? "relevance";
  results.sort((a, b) => {
    if (sort === "rating") return b.rating - a.rating;
    if (sort === "eta") return a.eta_minutes - b.eta_minutes;
    if (sort === "price") return a._minPrice - b._minPrice;
    return b._score - a._score || b.rating - a.rating || a.eta_minutes - b.eta_minutes;
  });

  if (tokens.length > 0 && results.length === 0) notes.push(`Nothing safe for you matched "${input.query}".`);
  if (blockedTotal > 0) notes.push(`${blockedTotal} matching dish(es) were hidden because they conflict with your diet or allergies.`);
  if (ctx.unmappedAllergens.length > 0)
    notes.push(`We can't check ${ctx.unmappedAllergens.join(", ")} against our menu data, so no dish can be shown as safe.`);

  return {
    restaurants: results.slice(0, limit).map(({ _score, _minPrice, ...rest }) => rest),
    total: results.length,
    applied_filters: { diet: ctx.diet, exclude_allergens: [...ctx.allergens], unmapped_allergens: [...ctx.unmappedAllergens], city, notes },
    excluded: { closed_restaurants: closedExcluded, blocked_dishes: blockedTotal },
  };
}

export async function getMenu(s: Services, user: UserRow, input: MenuIn): Promise<MenuOut> {
  const cat = await s.catalog.get();
  const id = String(input.restaurant_id ?? "").trim().toUpperCase();
  const r = cat.byId.get(id);
  if (!r)
    throw new AppError("RESTAURANT_NOT_FOUND", `No restaurant with id "${input.restaurant_id}".`, "Use an id returned by search_restaurants, e.g. R001.");
  const cart = await getCartRow(s.db, user.id);
  const { tokens } = parseQuery(input.query);
  let ctx = safetyContextFor(user, cart);
  ctx = tighten(ctx, { diet: input.veg_only ? "veg" : undefined, allergens: input.exclude_allergens });
  const loc = userLocation(user, cat.cityCentres);
  const km = haversineKm(loc, r);
  const open = isRestaurantOpen(r, s.clock.now(), s.env.ENFORCE_OPEN_HOURS);
  const spiceMax = num(input.spice_max);
  const maxPrice = num(input.max_price);
  const notes: string[] = [];
  if (!open) notes.push("This restaurant is closed and cannot take orders right now.");

  const views = (cat.dishesByRestaurant.get(r.id) ?? [])
    .filter((d) => (tokens.length ? matchScore(tokens, d.name) > 0 : true))
    .filter((d) => (spiceMax !== undefined ? d.spiceLevel <= spiceMax : true))
    .filter((d) => (maxPrice !== undefined ? d.priceInr <= maxPrice : true))
    .map((d) => dishView(d, r, { ctx, loc }, km));
  const safeCount = views.filter((v) => v.safe_for_you).length;
  const blockedCount = views.length - safeCount;
  if (blockedCount > 0) notes.push(`${blockedCount} dish(es) are blocked for you; see blocked_reasons.`);
  // Safe dishes first; blocked ones stay visible (unless only_safe) so the caller can explain.
  views.sort((a, b) => Number(b.safe_for_you) - Number(a.safe_for_you) || b.rating - a.rating);

  return {
    restaurant: restaurantView(r, loc, cat.medianPrep.get(r.id) ?? 20, open),
    dishes: input.only_safe ? views.filter((v) => v.safe_for_you) : views,
    safe_count: safeCount,
    blocked_count: blockedCount,
    applied_filters: { diet: ctx.diet, exclude_allergens: [...ctx.allergens], unmapped_allergens: [...ctx.unmappedAllergens], city: r.city, notes },
  };
}
