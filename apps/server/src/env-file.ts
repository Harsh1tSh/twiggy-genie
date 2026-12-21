import { existsSync } from "node:fs";
import path from "node:path";

/** Loads the repo-root .env (if present) without overriding real environment variables. */
export function loadDotEnv(): void {
  let dir = process.cwd();
  for (let i = 0; i < 4; i++) {
    const p = path.join(dir, ".env");
    if (existsSync(p)) {
      process.loadEnvFile(p);
      return;
    }
    dir = path.dirname(dir);
  }
}
