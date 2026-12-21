import { RULES } from "../config";
import { AppError } from "../commerce/errors";

/**
 * Quantity rule: whole number 1-20 per dish. 0 is allowed only in "set" mode (it removes the
 * item). Rejects negatives, fractions, NaN, Infinity, strings and huge values.
 */
export function validateQuantity(raw: unknown, mode: "add" | "set"): number {
  const q = raw === undefined || raw === null ? 1 : raw;
  const min = mode === "set" ? 0 : RULES.MIN_QTY;
  if (typeof q !== "number" || !Number.isFinite(q) || !Number.isInteger(q) || q < min || q > RULES.MAX_QTY_PER_DISH) {
    throw new AppError(
      "INVALID_QUANTITY",
      `Quantity must be a whole number from ${min} to ${RULES.MAX_QTY_PER_DISH}; got ${JSON.stringify(raw)}.`,
      mode === "set"
        ? `Use a whole number 0-${RULES.MAX_QTY_PER_DISH}; 0 removes the item.`
        : `Use a whole number 1-${RULES.MAX_QTY_PER_DISH}. To remove an item use mode "set" with quantity 0.`,
      { received: typeof q === "number" ? q : String(q), min, max: RULES.MAX_QTY_PER_DISH },
    );
  }
  return q;
}
