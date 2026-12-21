import { count } from "drizzle-orm";
import { type Clock, systemClock } from "./clock";
import { Catalog } from "./commerce/catalog";
import type { Services } from "./commerce/services";
import type { Env } from "./config";
import { createDb, type DbHandle } from "./db/client";
import { restaurants } from "./db/schema";
import { seed } from "./db/seed";
import { logger } from "./logger";

/** Connects, migrates, seeds an empty database, and builds the service container. */
export async function bootstrap(env: Env, clock: Clock = systemClock): Promise<{ services: Services; handle: DbHandle }> {
  const handle = await createDb({ url: env.DATABASE_URL, pgliteDir: env.PGLITE_DIR });
  await handle.migrate();
  const [row] = await handle.db.select({ n: count() }).from(restaurants);
  if ((row?.n ?? 0) === 0) {
    const r = await seed(handle.db);
    logger.info({ restaurants: r.restaurants, dishes: r.dishes, flagged: r.flaggedRestaurants.length }, "seeded empty database");
  }
  const services: Services = { db: handle.db, clock, env, catalog: new Catalog(handle.db, env.CATALOG_CACHE_SECONDS * 1000) };
  await services.catalog.get();
  return { services, handle };
}
