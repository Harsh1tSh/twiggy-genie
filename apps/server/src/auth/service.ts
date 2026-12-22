import {
  EvalTokenRequestSchema,
  LoginRequestSchema,
  ProfilePatchSchema,
  SignupRequestSchema,
  normalizeAllergens,
  normalizeCity,
  normalizeDiet,
} from "@twiggy/shared";
import { and, eq, gt, isNull } from "drizzle-orm";
import type { z } from "zod";
import { RULES } from "../config";
import { apiTokens, users } from "../db/schema";
import { AppError } from "../commerce/errors";
import { getUser, toProfile, type UserRow } from "../commerce/profile";
import type { Services } from "../commerce/services";
import { hashPassword, randomId, sha256, verifyPassword } from "./crypto";

const TOKEN_TTL_MS = 30 * 24 * 3600_000;
const DEFAULT_CITY = "Bengaluru";

async function issueToken(s: Services, userId: string, kind: "session" | "eval"): Promise<string> {
  const token = randomId(kind === "eval" ? "twe" : "tws");
  const now = s.clock.now();
  await s.db.insert(apiTokens).values({
    id: randomId("tok", 9),
    userId,
    tokenHash: sha256(token),
    kind,
    createdAt: now,
    expiresAt: new Date(now.getTime() + TOKEN_TTL_MS),
  });
  return token;
}

/** Bearer token → user, or null. Constant-time enough: lookup is by SHA-256 of the token. */
export async function resolveToken(s: Services, bearer: string | undefined | null): Promise<UserRow | null> {
  if (!bearer) return null;
  const token = bearer.replace(/^Bearer\s+/i, "").trim();
  if (token.length < 20 || token.length > 200) return null;
  const [row] = await s.db
    .select({ userId: apiTokens.userId })
    .from(apiTokens)
    .where(and(eq(apiTokens.tokenHash, sha256(token)), isNull(apiTokens.revokedAt), gt(apiTokens.expiresAt, s.clock.now())))
    .limit(1);
  return row ? getUser(s.db, row.userId) : null;
}

function parseBudget(raw: unknown): number {
  const n = typeof raw === "string" ? Number(raw.replace(/[₹,\s]|rs\.?|inr/gi, "")) : raw;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return RULES.DEFAULT_BUDGET_INR;
  return Math.min(100000, Math.max(50, Math.round(n)));
}

/**
 * POST /api/eval/token: a fresh user with the given profile. Lenient: case-insensitive, trimmed,
 * allergen aliases accepted, unknown city → Bengaluru (with a note), unknown diet → veg (fail safe).
 */
export async function createEvalUser(s: Services, body: unknown) {
  const parsed = EvalTokenRequestSchema.safeParse(body ?? {});
  const input = parsed.success ? parsed.data : {};
  const notes: string[] = [];
  let diet = normalizeDiet(input.diet);
  if (!diet) {
    if (input.diet) notes.push(`Unknown diet "${input.diet}"; using veg (the safe default).`);
    diet = input.diet ? "veg" : "nonveg";
  }
  const rawAllergens = typeof input.allergens === "string" ? [input.allergens] : (input.allergens ?? []);
  const allergens = normalizeAllergens(rawAllergens.slice(0, 20));
  if (allergens.unknown.length) notes.push(`Could not map allergens ${allergens.unknown.join(", ")}; every dish will be blocked until removed.`);
  let city = normalizeCity(input.city);
  if (!city) {
    if (input.city) notes.push(`We don't deliver in "${input.city}"; using ${DEFAULT_CITY}.`);
    city = DEFAULT_CITY;
  }
  const id = randomId("usr", 12);
  await s.db.insert(users).values({
    id,
    diet,
    allergens: allergens.codes,
    unmappedAllergens: allergens.unknown,
    city,
    addressText: "",
    budgetInr: parseBudget(input.budget),
    isEval: true,
    createdAt: s.clock.now(),
  });
  const token = await issueToken(s, id, "eval");
  const user = (await getUser(s.db, id))!;
  return { token, user_id: id, profile: toProfile(user), notes };
}

export async function signup(s: Services, body: unknown) {
  const p = SignupRequestSchema.safeParse(body);
  if (!p.success) throw new AppError("INVALID_INPUT", "Invalid signup details.", "Send email, a password of 8+ characters, and optional profile fields.", { issues: p.error.issues.map((i) => i.path.join(".")) });
  const { email, password, name, diet, allergens, city, budget } = p.data;
  const [exists] = await s.db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  if (exists) throw new AppError("INVALID_INPUT", "An account with this email already exists.", "Log in instead.");
  const a = normalizeAllergens(allergens ?? []);
  const id = randomId("usr", 12);
  await s.db.insert(users).values({
    id,
    email,
    passwordHash: await hashPassword(password),
    name: name ?? null,
    diet: normalizeDiet(diet) ?? "nonveg",
    allergens: a.codes,
    unmappedAllergens: a.unknown,
    city: normalizeCity(city) ?? DEFAULT_CITY,
    budgetInr: budget ?? RULES.DEFAULT_BUDGET_INR,
    createdAt: s.clock.now(),
  });
  return { token: await issueToken(s, id, "session"), profile: toProfile((await getUser(s.db, id))!) };
}

export async function login(s: Services, body: unknown) {
  const p = LoginRequestSchema.safeParse(body);
  const fail = new AppError("UNAUTHORIZED", "Wrong email or password.", "Check the credentials and try again.");
  if (!p.success) throw fail;
  const [u] = await s.db.select().from(users).where(eq(users.email, p.data.email)).limit(1);
  // Verify against a dummy hash when the user is unknown, so timing doesn't reveal accounts.
  const ok = await verifyPassword(u?.passwordHash ?? (await dummyHash()), p.data.password);
  if (!u || !u.passwordHash || !ok) throw fail;
  return { token: await issueToken(s, u.id, "session"), profile: toProfile(u) };
}
let dummy: Promise<string> | null = null;
const dummyHash = () => (dummy ??= hashPassword("timing-equalizer-not-a-real-password"));

export async function logout(s: Services, user: UserRow, bearer: string) {
  const token = bearer.replace(/^Bearer\s+/i, "").trim();
  await s.db
    .update(apiTokens)
    .set({ revokedAt: s.clock.now() })
    .where(and(eq(apiTokens.userId, user.id), eq(apiTokens.tokenHash, sha256(token))));
}

export async function updateProfile(s: Services, user: UserRow, body: unknown) {
  const p = ProfilePatchSchema.safeParse(body);
  if (!p.success) throw new AppError("INVALID_INPUT", "Invalid profile update.", "Check the field types.", { issues: p.error.issues.map((i) => i.path.join(".")) });
  const d = p.data;
  const patch: Partial<typeof users.$inferInsert> = {};
  if (d.name !== undefined) patch.name = d.name;
  if (d.diet !== undefined) {
    const diet = normalizeDiet(d.diet);
    if (!diet) throw new AppError("INVALID_INPUT", `Unknown diet "${d.diet}".`, "Use jain, veg, eggetarian or nonveg.");
    patch.diet = diet;
  }
  if (d.allergens !== undefined) {
    const a = normalizeAllergens(d.allergens);
    patch.allergens = a.codes;
    patch.unmappedAllergens = a.unknown;
  }
  if (d.city !== undefined) {
    const c = normalizeCity(d.city);
    if (!c) throw new AppError("INVALID_INPUT", `We don't deliver in "${d.city}".`, "Choose Bengaluru, Mumbai, Delhi, Hyderabad, Chennai or Pune.");
    patch.city = c;
    // A new city without new coordinates falls back to that city's centre.
    if (c !== user.city && d.lat === undefined && d.lng === undefined) {
      patch.lat = null;
      patch.lng = null;
    }
  }
  if (d.address_text !== undefined) patch.addressText = d.address_text;
  if (d.lat !== undefined) patch.lat = d.lat;
  if (d.lng !== undefined) patch.lng = d.lng;
  if (d.budget_inr !== undefined) patch.budgetInr = d.budget_inr;
  if (Object.keys(patch).length) await s.db.update(users).set(patch).where(eq(users.id, user.id));
  return { profile: toProfile((await getUser(s.db, user.id))!) };
}

export type EvalTokenBody = z.infer<typeof EvalTokenRequestSchema>;
