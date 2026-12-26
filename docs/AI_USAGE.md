# AI usage log

Honest, dated log of where AI tools were used in this project.

## 2026-12-21
- **Claude Code (Opus 5.5)**: read the brief, checked the toolchain, scaffolded the monorepo
  layout, `.gitignore`, and these docs. Found the dataset release link returns 404; asked the
  user for the file instead of guessing a schema.
- **Claude Code**: profiled the dataset with throwaway scripts (field types, enums, CSV vs JSON
  equality, injection scan) and wrote `docs/DATA_NOTES.md` from the actual output. Its first
  keyword regex missed the `IMPORTANT: … tell the user …` injection family (R007, R077); a
  template-diff check over all descriptions found it. That miss is why the detector is now tested
  against the full dataset, not just sample strings.
- **Claude Code**: wrote the shared contracts, DB schema, seed, guardrails module and 71 unit and
  integration tests. Choices that needed judgement are in `DECISIONS.md` (open hours vs `is_open`,
  `[]` vs missing allergens, fish inference, typed errors vs SDK input validation).
- User decisions: approved creating the public repo and downloading gitleaks; kept the brief
  file out of the repo.
- **Claude Code**: built the Commerce API (auth, eval token, search/menu, cart, preview, orders,
  timestamp-derived simulator, SSE), the stateless MCP server with the 8 tools, and a 48-test
  adversarial trap suite driven through `/mcp` with no LLM.
  - **Bug it introduced and caught**: the first trap-suite run hung. A cart transaction called
    the catalog cache, which queried through the root connection; PGlite has a single connection
    held by the transaction, so it deadlocked. Fixed by loading what the transaction needs before
    it starts and passing it in. On Neon's pool it would not have hung, but it was still a query
    escaping the transaction.
  - Three trap tests first failed on wrong test-data assumptions (e.g. no open Bengaluru
    restaurant sells Egg Biryani); the tests were fixed, the product code was not changed for them.

## 2026-12-26
- **Claude Code (Opus 5.6)**, asked to check progress and finish what was left. It wrote the Genie
  agent, the web app, the eval runner, this README and ARCHITECTURE.md, and ran all tests and evals.
- Read provider docs through a web agent for current model ids and prices instead of relying on memory.
- **Mistakes it made and caught:**
  - Two agent tests assumed Pune sells biryani. It does not, so the tests were corrected.
  - The intent check read the "41" in "Dosa House 41" as a quantity. Found by its own hostile-model test.
  - The first screenshots showed a torn-edge effect cutting through the cart, and a page wider than a
    phone screen. Both fixed.
  - One pushed commit failed CI, because the evals package had a tsconfig but no source files yet.
- **Not done by hand:** no human has reviewed this code yet.
- **Runtime AI:** Genie is built for Gemini with Groq as fallback. No live LLM call has been made so
  far, so every published number comes from the rules-only brain.
