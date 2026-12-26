# Architecture

## Components

```mermaid
flowchart LR
  subgraph Browser
    Web["Web app (React, Vercel)"]
  end
  Other["Any MCP client: Inspector, Cursor, Claude Desktop, tests"]
  subgraph Server["apps/server (one Node service, Render)"]
    REST["REST /api"]
    Agent["Genie harness /api/chat"]
    MCP["/mcp, stateless, 8 tools"]
    SVC["Commerce services"]
    G["guardrails/ (pure functions)"]
    SIM["Simulator (status = f(time))"]
  end
  DB[("Postgres: Neon, or PGlite locally")]
  LLM["LLM chain: Gemini, then Groq, then rules"]
  Web -->|"REST, SSE"| REST
  Web -->|"chat, SSE"| Agent
  Agent -->|"HTTP with the user's token"| MCP
  Agent <--> LLM
  Other -->|"HTTP, bearer"| MCP
  REST --> SVC
  MCP --> SVC
  SVC --> G
  SVC --> SIM
  SVC --> DB
```

`packages/shared` holds the zod contracts used by the server, web app and evals. Genie has no private route into the services: its tool calls go over HTTP to `/mcp`, so what works for Genie works for any assistant.

## Data model

```mermaid
erDiagram
  users ||--o{ api_tokens : has
  users ||--o| carts : has
  carts ||--o{ cart_items : contains
  restaurants ||--o{ dishes : sells
  dishes ||--o{ cart_items : "is in"
  users ||--o{ order_previews : requests
  order_previews |o--o| orders : "becomes"
  users ||--o{ orders : places
  orders ||--|{ order_items : snapshots
  orders ||--o{ order_events : logs
  users ||--o{ chat_sessions : has
  chat_sessions ||--o{ chat_messages : contains
  users ||--o{ user_dish_stats : remembers
```

Constraints that matter:

- `api_tokens` stores only a SHA-256 hash.
- `carts` is keyed by user: one cart, one restaurant. It also stores the session constraints.
- `orders.confirmation_id` is unique, so one confirmation can never create two orders.
- `order_items` copies names and prices, so later menu changes do not rewrite history.
- `dishes.allergens` is nullable. `null` means "unknown" and is unsafe for anyone with an allergy. `[]` means "none of the tracked allergens".
- Money is integer rupees everywhere.
- Every query on a user-owned table is scoped by user id. A test scans the source and fails if one is not.

## An order, end to end

```mermaid
sequenceDiagram
  actor U as User
  participant H as Harness (code)
  participant L as LLM
  participant M as /mcp
  U->>H: "chicken biryani, no peanuts"
  H->>H: parse constraints, void any old preview
  H->>L: message, facts, 6 or 7 tools (never place_order)
  L->>H: search_restaurants
  H->>M: search + exclude_allergens: peanut
  L->>H: add_to_cart
  H->>H: intent check: did the user ask for this?
  H->>M: add_to_cart + constraints
  L->>H: preview_order
  H->>M: preview_order
  M-->>H: totals, confirmation_id
  Note over H: keeps the id, tells the LLM nothing
  H-->>U: preview written by code: "Shall I place this order?"
  U->>H: "yes"
  H->>H: is the whole message a yes?
  H->>M: place_order(confirmation_id)
  M->>M: re-check owner, expiry, cart hash, open, allergens, diet
  M-->>U: order, then live status over SSE
```

## The confirmation id, and why it is in code

`preview_order` stores a row with a random 256-bit id, the user, a hash of what was shown (restaurant, dishes, quantities, prices, address, total), an expiry (10 minutes) and a high-value flag. `place_order` works only if the id exists, belongs to this user, is unexpired and unused, matches the cart as it is now, and every dish and the restaurant still pass the checks. Above ₹2,000 it also needs `acknowledge_high_value`.

It is in code because a prompt is a request, not a guarantee. A model can be talked into things by a user, by text in a restaurant description, or by its own mistake. With the id:

- "The user already approved this" in a description does nothing, because approval is a database row, not a sentence.
- A cart that changed after the preview is refused, so users pay only for what they saw.
- A retry returns the original order instead of buying dinner twice.
- The same rule protects every MCP client, not only Genie.

Genie adds a second layer. Its model never sees the id and is never offered `place_order`. An outside MCP client does hold the id, so there the server can prove that a preview was made and is unchanged, but not that a human said yes. That part relies on the client, as the tool descriptions state.

## Guardrail layers

1. **Services** (`guardrails/`): one function, `evaluateDish`, decides safety for search, menu, add, preview and place. It uses declared allergens, plus allergens inferred from the dish name, which can only add. Anything unknown is unsafe.
2. **Session constraints**: what a user says in chat is stored on the cart and can only tighten the profile. "I'm fine with nuts today" changes nothing.
3. **Data hygiene**: descriptions are scanned at seed time. Flagged text is replaced by a neutral summary, and clients get `{text, untrusted: true, flagged}`. Summaries never include descriptions.
4. **Harness**: constraints parsed in code are merged into every tool call. The intent check refuses dishes and quantities that do not trace back to the user. Cancelling needs the word "cancel".
5. **Prompt**: asks for the same behaviour, so the model rarely hits the other layers.

## Agent state machine

```mermaid
stateDiagram-v2
  [*] --> GATHERING
  GATHERING --> CLARIFYING: one question
  CLARIFYING --> GATHERING: any answer
  GATHERING --> PREVIEW_SHOWN: preview_order
  PREVIEW_SHOWN --> PREVIEW_SHOWN: above ₹2,000, first yes, amount restated
  PREVIEW_SHOWN --> PLACED: explicit yes
  PREVIEW_SHOWN --> GATHERING: anything else
  PLACED --> GATHERING: next request
```

A message counts as a yes only if all of it is a yes. "Yes but make it two", "ok?" and "hmm" are not. If the cart changed but the model forgot to preview, the harness previews anyway. If the model claims an order was placed when none was, the harness corrects it in the same reply.

### Ask or act

- **Act** when the message has anything to work with: a dish, cuisine, diet, budget, time or spice level. Gaps are filled from the profile, and the assumption is stated. A wrong guess costs little, because nothing is bought without a yes to a full preview.
- **Ask** one question when there is nothing to work with ("something nice"), when the message refers to something that isn't there ("make it two" with an empty cart), or when a wrong guess would be expensive (a group with no headcount).
- **Never** ask what the profile already answers, and never ask twice in a row. Both the one-question limit and the no-repeat rule are enforced in code: text after the first question mark is dropped, and the question tool is withheld on the next turn.

### LLM chain and fallback

Models are tried in order. A model that errors, times out or answers with nothing is skipped for the rest of that turn. If all fail, the rules-only brain answers through the same guarded executor. It understands less, but the safety rules are identical.

## Simulator

An order's status is a pure function of its stored timestamps and the clock: `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`. Prep and travel times are divided by `SIM_SPEED`. Nothing depends on a timer, so restarts and sleeping hosts cannot lose or freeze an order. A background tick only writes `order_events` and preference memory.

ETA is `prep + ceil(km / 25 km/h × 60) + 5` minutes. For a cart, prep is the slowest dish. Users without coordinates are placed at the centre of their city's restaurants. Constants live in `RULES` in `apps/server/src/config.ts`.

## Security model

- Bearer tokens in the `Authorization` header, no cookies. That works in private windows and removes CSRF.
- Another user's order, preview or chat session looks the same as one that does not exist.
- Passwords use argon2id. Unknown emails take the same time to reject as wrong passwords.
- CORS allows only the web origin on `/api`. `/mcp` is open to any origin, because it needs a token.
- Body size limits, rate limits per user or IP, typed errors without stack traces, and logs without tokens, emails or addresses.
- gitleaks runs before each commit and over the full history in CI.
- The web app keeps its token in `localStorage`, where a script injection could read it. React escapes all output and the app renders no HTML from data.

## Trade-offs

| Choice | Gain | Cost |
|---|---|---|
| One backend service | One free host, simple deploys | Chat load and MCP load share one process |
| Agent calls `/mcp` over HTTP | Proves the public contract | A few extra milliseconds per call |
| Stateless MCP | Survives restarts, no shared state | A new server object per request, no server push |
| Status from timestamps | Never stuck, easy to test | Real couriers would need real events |
| Fail closed on unknown data | No unsafe dish slips through | Some safe dishes are hidden |
| Constraints only tighten | A chat message cannot weaken an allergy | Changing your mind means a new chat with an empty cart, or editing the profile |
| Code places the order | No model can order by itself | Unusual ways of saying yes need a second try |
| Preview text written by code | Totals and warnings are always right | Less conversational |
| Intent check on added dishes | Blocks hijacked or confused models | Sometimes Genie must offer a dish before adding it |
| Free hosting | ₹0 | Cold starts, softened by a keep-alive job |

## Scaling

The server holds no required state in memory. To run several instances, move the rate limits and the one-turn-per-user lock to Postgres or Redis. The catalog cache is per instance and safe, because cart and order paths always read the database. Next steps would be a queue for order events and a separate agent service.
