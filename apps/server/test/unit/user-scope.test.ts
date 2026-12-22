/**
 * Lint-style guard: every query that touches a user-owned table must be scoped by the user id.
 * A statement may opt out only with a `scope-ok: <reason>` comment on it or on the line above,
 * which keeps every exception visible in review.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "../../src");
const USER_TABLES = ["carts", "cartItems", "orderPreviews", "orders", "orderItems", "orderEvents", "chatSessions", "chatMessages", "userDishStats", "apiTokens"];
const SKIP = new Set(["db/schema.ts", "db/seed.ts"]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
  });
}

/** Splits source into statements on `;` (ignoring line comments). Good enough for drizzle chains. */
function statements(src: string): { text: string; line: number }[] {
  const out: { text: string; line: number }[] = [];
  let start = 0;
  for (let i = 0; i < src.length; i++) {
    // Skip line comments so a `;` inside a comment does not end a statement.
    if (src[i] === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (src[i] === ";") {
      out.push({ text: src.slice(start, i), line: src.slice(0, start).split("\n").length });
      start = i + 1;
    }
  }
  return out;
}

export function unscopedQueries(): string[] {
  const problems: string[] = [];
  for (const file of files(SRC)) {
    const rel = path.relative(SRC, file).replaceAll("\\", "/");
    if (SKIP.has(rel)) continue;
    for (const st of statements(readFileSync(file, "utf8"))) {
      const tables = USER_TABLES.filter((t) => new RegExp(`\\.(from|update|delete|insert|innerJoin)\\(\\s*${t}\\b`).test(st.text));
      if (!tables.length) continue;
      if (/scope-ok:/.test(st.text)) continue;
      if (/\buserId\b|\buser\.id\b/.test(st.text)) continue;
      problems.push(`${rel}:${st.line} touches ${tables.join(", ")} without a user scope`);
    }
  }
  return problems;
}

describe("user scoping", () => {
  it("every query on a user-owned table is scoped by user id (or carries a scope-ok reason)", () => {
    expect(unscopedQueries()).toEqual([]);
  });
});
