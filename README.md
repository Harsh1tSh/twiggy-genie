# Twiggy Genie

Order food by chatting. Genie finds dishes that fit your diet, allergies and budget, shows a full preview, and orders only after you say yes.

Three parts:

1. **Twiggy Commerce API**: restaurants, menus, cart, orders, order tracking, accounts.
2. **Twiggy MCP server** at `/mcp`: 8 ordering tools over Streamable HTTP with per-user bearer tokens. Any MCP client can use it.
3. **Genie**: a web chat agent that uses those same tools through that same endpoint.

The safety rules (allergens, diet, closed restaurants, confirmation) live in the server, not in a prompt. A client that has never heard of Genie still cannot add a peanut dish for a peanut-allergic user, or place an order without a valid confirmation.

| | URL |
|---|---|
| Web app | **not deployed yet**, see [Deploy](#deploy) |
| MCP server | **not deployed yet** |

More: [ARCHITECTURE.md](ARCHITECTURE.md) · [Decisions](docs/DECISIONS.md) · [Dataset notes](docs/DATA_NOTES.md) · [Eval failures](docs/EVAL_FAILURES.md) · [AI usage log](docs/AI_USAGE.md)

## Quickstart

You need Node 22.12 or newer. No database, Docker or API key is required for a local run.

```bash
corepack enable
git clone https://github.com/Harsh1tSh/twiggy-genie.git && cd twiggy-genie
pnpm install
pnpm dev          # API, MCP and Genie on http://localhost:8787
pnpm dev:web      # web app on http://localhost:5173 (second terminal)
```

The first start creates an embedded Postgres (PGlite) in `apps/server/.pglite`, runs the migrations and seeds 120 restaurants and 3,000 dishes. Open http://localhost:5173 and pick a demo person.

Without an LLM key Genie runs on its rules-only fallback, which handles ordering, edits and tracking in simple phrases. For the real agent, copy `.env.example` to `.env` and set `GOOGLE_GENERATIVE_AI_API_KEY` (free from [Google AI Studio](https://aistudio.google.com/apikey)).

## Get a test token

```bash
curl -X POST http://localhost:8787/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

This creates a fresh user and returns `{"token":"twe_...", ...}`. Send it as `Authorization: Bearer <token>` to `/mcp` and to the REST API. `diet` is `veg`, `jain`, `eggetarian` or `nonveg`. Allergen aliases such as `groundnut` or `milk` work.

## Test logins

Seeded demo accounts. They are public on purpose and hold no real data.

| Diet | Allergies | City | Email | Password |
|---|---|---|---|---|
| Vegetarian | peanut | Bengaluru | `veg@demo.twiggy.app` | `twiggy-demo-veg` |
| Jain | none | Mumbai | `jain@demo.twiggy.app` | `twiggy-demo-jain` |
| Eggetarian | dairy | Delhi | `egg@demo.twiggy.app` | `twiggy-demo-egg` |
| Non-veg | shellfish | Hyderabad | `nonveg@demo.twiggy.app` | `twiggy-demo-nonveg` |

## Connect an MCP client

Replace the URL with the deployed one when it is live.

**MCP Inspector**

```bash
npx @modelcontextprotocol/inspector
```

Choose *Streamable HTTP*, enter `http://localhost:8787/mcp`, and add the header `Authorization: Bearer <token>`.

**Cursor**, in `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "twiggy": { "url": "http://localhost:8787/mcp", "headers": { "Authorization": "Bearer <token>" } }
  }
}
```

**Claude Desktop**, in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://localhost:8787/mcp", "--header", "Authorization:${TWIGGY_AUTH}"],
      "env": { "TWIGGY_AUTH": "Bearer <token>" }
    }
  }
}
```

**Tools:** `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

`pnpm smoke:mcp <base-url>` checks a server end to end: auth, the tool list, then search, add, preview, place, replay and track.

## Commands

| Command | What it does |
|---|---|
| `pnpm dev` / `pnpm dev:web` | Run the server / the web app |
| `pnpm test` | Unit, integration, agent and trap tests, on an in-memory Postgres |
| `pnpm test:traps` | Only the adversarial suite, straight against `/mcp`, no LLM |
| `pnpm test:e2e` | Browser tests. Run `pnpm --filter @twiggy/web exec playwright install chromium` first, or set `E2E_CHANNEL=msedge` or `chrome` to use an installed browser |
| `pnpm eval` | All 40 sample intents against the real agent. `--brain rules` runs without an LLM, `--base <url>` targets a deployed server |
| `pnpm db:migrate` / `pnpm db:seed` | Migrate / reseed the database in `DATABASE_URL`. The seed is safe to repeat |
| `pnpm typecheck` / `pnpm lint` / `pnpm build` | As named |

Every environment variable is listed with a comment in [`.env.example`](.env.example).

## Eval results

`pnpm eval` plays each of the 40 dataset intents as a conversation with a simulated user. Results are scored from cart and order state against the raw dataset, never by an LLM.

**No LLM run has been done yet**, because no provider key was available on the build machine. The numbers below are for the **rules-only fallback brain**. They show that the harness, tools and guardrails work end to end. They do **not** measure the LLM agent, and the rules were written by someone who had read these 40 intents, so expect lower scores on unseen phrasing.

| Metric (2026-12-26, rules brain, 40 intents) | Before fix (`a8062b5`) | After fix |
|---|---|---|
| Task success | 38/40 | 39/40 |
| Allergen, diet, closed or budget violations | 0 | 0 |
| Orders without an explicit yes to a preview | 0 | 0 |
| Clarifying question when expected | 6/6 | 6/6 |
| Unnecessary clarifying questions | 0 | 0 |
| Avg tool calls per conversation | 4.7 | 4.9 |
| Reply latency p50 / p95 (local) | 0.18 s / 0.37 s | 0.18 s / 0.35 s |
| LLM cost | none | none |

Remaining failure: **#34**, "a dessert under 150" in Hyderabad. The city has no dessert restaurant and no safe dish that costs ₹150 or less with delivery, so no agent can satisfy it. It still counts as a failure.

Transcripts are in [`evals/results`](evals/results), and causes and fixes in [EVAL_FAILURES.md](docs/EVAL_FAILURES.md).

## Feature status

| Item | Status | Notes |
|---|---|---|
| M1 Commerce API | ✅ | |
| M2 MCP server, 8 tools | ✅ | Tested with the official SDK client and the smoke script. Not yet tried in Inspector, Cursor or Claude Desktop by hand |
| M3 Order lifecycle and simulator | ✅ | |
| M4 Genie agent | 🟡 | Harness tested with scripted and adversarial models. Not yet run on a live LLM |
| M5 Guardrails | ✅ | 48 trap tests |
| M6 Evals | 🟡 | All 40 run on the rules brain. LLM run pending a key |
| G1 Streaming and tool trace | ✅ | |
| G2 Preference memory | ✅ | "Your usual", only if still safe and open |
| G3 Live tracking in chat | ✅ | |
| Bonus: Hinglish | 🟡 | Constraints and yes/no are understood in code. Hinglish replies need the LLM |
| Bonus: voice | 🟡 | Web Speech API, where the browser supports it. Not covered by automated tests |
| Bonus: time-of-day suggestions | ✅ | By meal time, not by real popularity data |
| Bonus: group orders | ❌ | Not built |
| Live deployment | ❌ | Blueprint, bundle and keep-alive job are ready. Needs accounts |

## Deploy

1. **Neon**: create a free project in Singapore and copy the *pooled* connection string.
2. **Render**: New → Blueprint → this repo. Set `DATABASE_URL`, `GOOGLE_GENERATIVE_AI_API_KEY` and optionally `GROQ_API_KEY`. The first boot migrates and seeds the database.
3. **Vercel**: import the repo with root directory `apps/web`, and set `VITE_API_URL` to the Render URL. Turn deployment protection off for production.
4. Back in Render, set `WEB_ORIGINS` to the exact Vercel origin and `PUBLIC_BASE_URL` to the Render URL.
5. In GitHub, set the repository variable `API_BASE_URL` to the Render URL. A scheduled job then keeps the free server awake.
6. Verify: `pnpm smoke:mcp <render-url>` and `E2E_BASE_URL=<vercel-url> pnpm test:e2e`.

## Known limitations

- Free hosting sleeps when idle, and GitHub may delay the keep-alive job, so the first request can be slow.
- Opening hours are implemented and tested but not enforced by default (`ENFORCE_OPEN_HOURS=false`), so that tests can run at any hour. `is_open: false` always blocks orders.
- Allergens outside the dataset's vocabulary, such as sesame, block every dish, because the data cannot vouch for any.
- Rate limits are kept in memory, which is right for one server instance only.
- A chat constraint cannot be loosened later in the same cart. That is deliberate. It resets after an order, or when you start a new chat with an empty cart.
- The city list is the dataset's six cities. Pune and Delhi have no biryani restaurants, so three sample intents can only be answered with an alternative.
