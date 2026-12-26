# Eval failure log

Only failures that were actually observed. Raw transcripts are in `evals/results`.

## 2026-12-26, rules-only brain, 40 intents

First run: [`2026-12-26T0506-rules`](../evals/results/2026-12-26T0506-rules.md), 38/40. Second run after the fixes: [`2026-12-26T0507-rules`](../evals/results/2026-12-26T0507-rules.md), 39/40. No LLM was involved in either.

### #5 "order 10 paneer biryanis for the office" (Pune): fixed

- **Seen:** Genie said there was no paneer biryani and offered alternatives. The user picked Kadai Paneer. Genie put **1** in the cart instead of 10 and ordered it for ₹258. The ₹2,000 double confirmation never came up.
- **Root cause:** the quantity was read only from the latest message. The user's "10" was one turn back, and picking an alternative silently reset it to 1.
- **Change:** a pick from Genie's shortlist now inherits the last quantity the user stated (`rules-brain.ts`). The LLM prompt has the same rule. A regression test covers it (`flows.test.ts`).
- **Re-run:** passes. Ten portions total more than ₹2,000, so Genie restates the amount and waits for a second yes.
- **Also learned:** Pune has no biryani restaurant at all, and neither does Delhi. Intents 5, 15 and 29 can only be answered with an alternative.

### #34 "a dessert under 150" (Hyderabad, tree-nut allergy): not fixable, reply fixed

- **Seen:** no order. Genie said nothing could be "confirmed safe", which blamed the allergy.
- **Root cause:** Hyderabad has no dessert restaurant and no safe dish at ₹120 or less, which is what ₹150 leaves after delivery. The reply gave the wrong reason.
- **Change:** when a stated budget is the limit, the reply says so and offers to raise it.
- **Re-run:** still counted as a failure, because no order can meet the expectation. The scorer adds a note but does not excuse it.

### Found by tests while building the agent

- "what does Dosa House 41 have" let a scripted hostile model add **10** portions. The 41 in the restaurant's name was read as a quantity, and a question was treated as a request. Names are now excluded from quantities, and questions can never add to the cart.
- "no peanuts or dairy" registered only the peanut allergy, because the pattern swallowed "or". Fixed and tested.

## LLM runs

None yet. Add them here once a provider key is configured.
