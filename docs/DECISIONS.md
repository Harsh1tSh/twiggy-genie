# Engineering decisions

Each entry: the decision, why, and what would change it.

## 2026-12-21: Local Postgres is PGlite, production is Neon
No Docker or Postgres is installed on the dev machine. Local dev and the test suite run against
PGlite (Postgres compiled to WASM, an npm package) through the same Drizzle schema and migrations,
so tests need no external service and run in CI as-is. Production uses Neon free Postgres.

## 2026-12-21: Dataset source
The brief's release (`neeraj0786/aiopen-r2-datasets`, tag `twiggy-v1`) returned 404 on
2026-12-21 (repo private or not yet published). Waiting on the official file from the user rather
than copying a dataset from another participant's repository.
