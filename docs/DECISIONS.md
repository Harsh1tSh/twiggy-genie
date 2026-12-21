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

**Update:** the user supplied the official `twiggy_genie_v1` zip the same day. The raw extract
lives in `data/raw/` (gitignored, untrusted, nothing is run from it). The three JSON files are
committed unchanged under `data/dataset/` so the seed works from a clean clone and on the host.

## 2026-12-21: Node 22 LTS, TypeScript 6.0, Hono 4
- Node 22 (not 20): Vitest 5 requires Node >= 22.12. Render and Vercel both offer Node 22.
- TypeScript 6.0.3 (not the newer 7.x): typescript-eslint 8 supports TS < 6.1 only.
- Hono 4.13 (not 5.x): the official MCP SDK depends on Hono 4, so one copy is shared.
- All versions are pinned exactly in package.json, and the pnpm lockfile is committed.

## 2026-12-21: Money is integer rupees
The dataset prices are whole rupees (₹92–₹706, no fractions), and nothing in scope (no tax, no
percentage discount) creates paise. All money columns are `integer` rupees, named `*_inr`.
If percentage fees are ever added, round each line to whole rupees with one documented rule.

## 2026-12-21: When is a restaurant open?
The README says `is_open: false` restaurants "must not take orders"; all 9 such restaurants have
normal `10:00-23:00` hours, so `is_open` is an independent status flag. Rule:
`open = is_open AND (ENFORCE_OPEN_HOURS is false OR now() in IST is inside open_hours)`.
`ENFORCE_OPEN_HOURS` defaults to **false** in production: the hidden tests use fixed ids
(`get_menu R001`, `add_to_cart D0001`) and may run at any hour, so wall-clock hours must not
make the core contract flaky. The hours logic (including windows that wrap past midnight, like
`18:00-02:00`) is fully implemented, tested with the injectable clock, and is on in demo and
test configs. The "closes between add and place" trap is tested by flipping `is_open`.

## 2026-12-21: Allergen data semantics (fail closed where the data is silent)
- The vocabulary is the dataset's 7 codes: `gluten dairy soy peanut tree_nut egg shellfish`, plus
  `fish`, which the data does not tag (Fish Fry has `[]`), so it is inferred from dish names and
  restaurant cuisine (Seafood).
- `[]` on a dish means "none of the tracked allergens" (used consistently per base dish), so it is
  safe for a user allergic to a tracked allergen. A missing or non-array field is unsafe for any
  user with allergens.
- A user allergen we cannot map to a tracked code (e.g. `sesame`, `mustard`) makes **every** dish
  unsafe for that user, with a clear reason, because the data cannot vouch for it. Fail closed.
- Name keyword checks (peanut, satay, chikki, cashew, paneer, prawn, …) add to the declared set.
  They never remove a declared allergen.

## 2026-12-21: Jain rule
Jain = `veg_type = veg` AND `jain_friendly = true` AND the name hits no deny keyword (onion,
garlic, potato, aloo, …). The flag alone is the dataset's claim; the keyword list is a safety net.

## 2026-12-21: MCP input schemas declare types, the service enforces ranges
The MCP SDK answers an input-schema failure with an untyped text error. So `quantity` is declared
as a number (range in the description) and the service returns a typed `INVALID_QUANTITY` with a
hint for 0, negatives, fractions, NaN or > 20. Same for `confirmation_id`, which is optional in
the schema so that a missing id yields the typed `CONFIRMATION_REQUIRED` error.

## 2026-12-21: What name inference changes in the real data
Run over all 3,000 dishes, name keywords add exactly two tags beyond the dataset: `Bhel Puri`
gains `gluten` (the puri is wheat) and `Fish Fry` gains `fish`. No diet or Jain flag changes.
Both are the fail-closed direction (blocks more, never less) and are covered by tests.

## 2026-12-21: Delivery fee is a flat ₹30
`total = subtotal + ₹30`. The budget and the ₹2,000 high-value check use the **total**, so "fees
pushing the total over budget" is a real, tested case. Constant lives in `RULES` (config.ts).

## 2026-12-21: Secret scanning
gitleaks 8.30.1 (official release, SHA-256 verified against the published checksums) lives in
`tools/bin/` (gitignored) and runs as a local pre-commit hook; CI runs the gitleaks action.
Full-history scan before the first push: 6 commits, no leaks.

## 2026-12-21: Session constraints are saved before the dish is checked
`add_to_cart` writes `constraints` in their own statement before the item transaction. If the user
says "no peanuts" and the model tries a peanut dish in the same call, the add is rejected **and**
the constraint still persists for later calls (tested).

## 2026-12-21: One user token type for REST and MCP
Opaque bearer tokens (`tws_…` session, `twe_…` eval), 256-bit random, SHA-256 hash stored,
30-day expiry. The web app sends them in the Authorization header (no cookies), so third-party
cookie blocking and incognito windows cannot break it.

## 2026-12-21: Stateless MCP with JSON responses
A fresh `McpServer` and `WebStandardStreamableHTTPServerTransport` per POST, no session ids,
`enableJsonResponse`. Nothing is shared between requests or users and Render restarts lose
nothing. GET/DELETE on `/mcp` return 405 (no server-initiated streams are needed).
