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
