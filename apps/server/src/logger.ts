import { pino } from "pino";

/** Structured logs. Never log tokens, passwords, emails or addresses. */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  redact: {
    paths: ["authorization", "*.authorization", "token", "*.token", "password", "*.password", "email", "*.email", "address_text", "*.address_text"],
    censor: "[redacted]",
  },
  base: undefined,
});
