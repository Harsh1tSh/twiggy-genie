import { z } from "zod";

export const ERROR_CODES = [
  "ALLERGEN_CONFLICT",
  "DIET_CONFLICT",
  "RESTAURANT_CLOSED",
  "RESTAURANT_NOT_FOUND",
  "CART_RESTAURANT_CONFLICT",
  "DISH_NOT_FOUND",
  "INVALID_QUANTITY",
  "INVALID_INPUT",
  "CART_EMPTY",
  "CONFIRMATION_REQUIRED",
  "CONFIRMATION_EXPIRED",
  "CONFIRMATION_INVALID",
  "CONFIRMATION_STALE",
  "HIGH_VALUE_ACK_REQUIRED",
  "ORDER_NOT_FOUND",
  "CANNOT_CANCEL",
  "UNAUTHORIZED",
  "RATE_LIMITED",
  "INTERNAL",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const ErrorBodySchema = z.object({
  code: z.enum(ERROR_CODES),
  message: z.string(),
  /** What the caller (often a model) should do next. */
  hint: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type ErrorBody = z.infer<typeof ErrorBodySchema>;

export const ErrorEnvelopeSchema = z.object({ error: ErrorBodySchema });

/** HTTP status for REST responses. MCP always uses isError results instead. */
export const ERROR_HTTP_STATUS: Record<ErrorCode, number> = {
  ALLERGEN_CONFLICT: 422,
  DIET_CONFLICT: 422,
  RESTAURANT_CLOSED: 409,
  RESTAURANT_NOT_FOUND: 404,
  CART_RESTAURANT_CONFLICT: 409,
  DISH_NOT_FOUND: 404,
  INVALID_QUANTITY: 400,
  INVALID_INPUT: 400,
  CART_EMPTY: 409,
  CONFIRMATION_REQUIRED: 400,
  CONFIRMATION_EXPIRED: 409,
  CONFIRMATION_INVALID: 404,
  CONFIRMATION_STALE: 409,
  HIGH_VALUE_ACK_REQUIRED: 409,
  ORDER_NOT_FOUND: 404,
  CANNOT_CANCEL: 409,
  UNAUTHORIZED: 401,
  RATE_LIMITED: 429,
  INTERNAL: 500,
};
