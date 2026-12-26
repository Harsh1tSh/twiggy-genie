import { z } from "zod";

const bool = z
  .string()
  .optional()
  .transform((v) => v === "1" || v?.toLowerCase() === "true");

const EnvSchema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().int().default(8787),
  /** Empty → embedded PGlite (local dev/tests). */
  DATABASE_URL: z.string().optional().default(""),
  PGLITE_DIR: z.string().default(".pglite"),
  /** Comma-separated exact origins allowed by CORS. */
  WEB_ORIGINS: z.string().default("http://localhost:5173"),
  PUBLIC_BASE_URL: z.string().default("http://localhost:8787"),
  ENFORCE_OPEN_HOURS: bool,
  SIM_SPEED: z.coerce.number().positive().default(30),
  SIM_ACCEPT_SECONDS: z.coerce.number().nonnegative().default(20),
  SIM_START_PREP_SECONDS: z.coerce.number().nonnegative().default(20),
  CONFIRMATION_TTL_SECONDS: z.coerce.number().int().positive().default(600),
  CATALOG_CACHE_SECONDS: z.coerce.number().nonnegative().default(30),
  EVAL_TOKEN_RATE_PER_MIN: z.coerce.number().int().positive().default(120),
  LOG_LEVEL: z.string().default("info"),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().optional(),
  GROQ_API_KEY: z.string().optional(),
  OPENROUTER_API_KEY: z.string().optional(),
  /** Ordered fallback chain, "provider:model,provider:model". Providers without a key are skipped. */
  GENIE_MODELS: z.string().default("google:gemini-3.8-flash,google:gemini-3.5-flash-lite,groq:openai/gpt-oss-120b"),
  /** "true": when every LLM fails (or no key is set), answer with the rules-only brain. */
  GENIE_RULES_FALLBACK: z.string().default("true").transform((v) => v !== "false" && v !== "0"),
  GENIE_MAX_STEPS: z.coerce.number().int().min(2).max(20).default(8),
  /** Where Genie reaches the MCP server. Empty: this server's own /mcp over loopback HTTP. */
  GENIE_MCP_URL: z.string().optional().default(""),
});

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  return EnvSchema.parse(source);
}

/**
 * Business constants. One place, documented in ARCHITECTURE.md.
 * Money is integer rupees everywhere.
 */
export const RULES = {
  /** Average two-wheeler speed in Indian city traffic. */
  AVG_SPEED_KMPH: 25,
  /** Pickup + handover at the door. */
  HANDOVER_BUFFER_MIN: 5,
  DELIVERY_FEE_INR: 30,
  HIGH_VALUE_THRESHOLD_INR: 2000,
  DEFAULT_BUDGET_INR: 500,
  MIN_QTY: 1,
  MAX_QTY_PER_DISH: 20,
  MAX_DISTINCT_ITEMS: 25,
  /** Spice level considered "spicy" when a user asks for it. */
  SPICY_MIN_LEVEL: 3,
  TIMEZONE_OFFSET_MIN: 330, // IST, used for open-hours checks
} as const;
