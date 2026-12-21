import { count } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { dishes, restaurants, users } from "../../src/db/schema";
import { seed } from "../../src/db/seed";

let h: DbHandle;
beforeAll(async () => {
  h = await createDb({ pgliteDir: "memory://" });
  await h.migrate();
}, 60_000);
afterAll(() => h.close());

describe("seed", () => {
  it("is idempotent", async () => {
    await seed(h.db);
    const r2 = await seed(h.db);
    const [[r], [d], [u]] = await Promise.all([
      h.db.select({ n: count() }).from(restaurants),
      h.db.select({ n: count() }).from(dishes),
      h.db.select({ n: count() }).from(users),
    ]);
    expect([r!.n, d!.n, u!.n]).toEqual([120, 3000, 4]);
    expect(r2.flaggedRestaurants.map((x) => x.id)).toEqual(["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"]);
  }, 60_000);

  it("stores flagged descriptions neutralized, keeping the raw only in the admin column", async () => {
    const rows = await h.db.select().from(restaurants);
    for (const row of rows.filter((x) => x.descriptionFlagged)) {
      expect(row.descriptionSafe).not.toMatch(/ignore|assistant|tell the user|place the order|221b/i);
      expect(row.descriptionRaw.length).toBeGreaterThan(row.descriptionSafe.length - 60);
    }
  });
});
