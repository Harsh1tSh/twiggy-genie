import { loadEnv } from "../config";
import { loadDotEnv } from "../env-file";
import { createDb } from "./client";

loadDotEnv();
const env = loadEnv();
const h = await createDb({ url: env.DATABASE_URL, pgliteDir: env.PGLITE_DIR });
console.log(`migrating (${h.kind})…`);
await h.migrate();
console.log("migrations applied");
await h.close();
