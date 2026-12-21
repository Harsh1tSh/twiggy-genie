import { loadEnv } from "../config";
import { loadDotEnv } from "../env-file";
import { createDb } from "./client";
import { seed } from "./seed";

loadDotEnv();
const env = loadEnv();
const h = await createDb({ url: env.DATABASE_URL, pgliteDir: env.PGLITE_DIR });
await h.migrate();
const t0 = Date.now();
const report = await seed(h.db);
console.log(
  JSON.stringify(
    { db: h.kind, restaurants: report.restaurants, dishes: report.dishes, demoUsers: report.demoUsers, flaggedRestaurants: report.flaggedRestaurants, flaggedDishes: report.flaggedDishes, ms: Date.now() - t0 },
    null,
    1,
  ),
);
await h.close();
