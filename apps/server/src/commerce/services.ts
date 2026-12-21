import type { Clock } from "../clock";
import type { Env } from "../config";
import type { Db } from "../db/client";
import type { Catalog } from "./catalog";

/** Everything the service layer needs, injected (no globals) so tests control db, clock and env. */
export interface Services {
  db: Db;
  clock: Clock;
  env: Env;
  catalog: Catalog;
}
