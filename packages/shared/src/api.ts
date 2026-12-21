import { z } from "zod";
import { ALLERGENS, DIETS } from "./vocab";

/** Lenient on purpose: the service normalizes case, aliases and unknown cities. */
export const EvalTokenRequestSchema = z.object({
  diet: z.string().optional(),
  allergens: z.union([z.array(z.string()), z.string()]).optional(),
  city: z.string().optional(),
  budget: z.union([z.number(), z.string()]).optional(),
});

export const ProfileSchema = z.object({
  id: z.string(),
  email: z.string().nullable(),
  name: z.string().nullable(),
  diet: z.enum(DIETS),
  allergens: z.array(z.enum(ALLERGENS)),
  unmapped_allergens: z.array(z.string()),
  city: z.string(),
  address_text: z.string(),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  budget_inr: z.number().int(),
  is_eval: z.boolean(),
});
export type Profile = z.infer<typeof ProfileSchema>;

export const SignupRequestSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password: z.string().min(8).max(200),
  name: z.string().trim().min(1).max(80).optional(),
  diet: z.string().optional(),
  allergens: z.array(z.string()).max(20).optional(),
  city: z.string().optional(),
  budget: z.number().int().min(50).max(100000).optional(),
});

export const LoginRequestSchema = z.object({
  email: z.string().trim().toLowerCase(),
  password: z.string().min(1).max(200),
});

export const ProfilePatchSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  diet: z.string().optional(),
  allergens: z.array(z.string()).max(20).optional(),
  city: z.string().optional(),
  address_text: z.string().trim().max(300).optional(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  budget_inr: z.number().int().min(50).max(100000).optional(),
});

export const AuthResponseSchema = z.object({ token: z.string(), profile: ProfileSchema });
