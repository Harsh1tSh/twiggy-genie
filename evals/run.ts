/**
 * End-to-end evals: real agent, real /mcp, simulated user, scored from REST state (score.ts).
 *
 *   pnpm eval                      all 40 intents against a local server it starts (keys from .env)
 *   pnpm eval --brain rules        the no-LLM fallback brain
 *   pnpm eval --base https://...   a deployed server
 *   pnpm eval --ids 1,5 --concurrency 1 --resume evals/results/<file>.json
 */
import type { ChatEvent, OrderOut } from "@twiggy/shared";
import { execSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { type Intent, intents, score, type Score, type Turn } from "./score";

const root = path.resolve(import.meta.dirname, "..");
const { values: a } = parseArgs({
  args: process.argv.slice(2).filter((x) => x !== "--"),
  options: { base: { type: "string" }, brain: { type: "string", default: "llm" }, ids: { type: "string" }, concurrency: { type: "string" }, resume: { type: "string" }, label: { type: "string" } },
});
const rules = a.brain === "rules";
const PORT = 8799;
const base = (a.base ?? `http://127.0.0.1:${PORT}`).replace(/\/$/, "");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Row { id: number; text: string; profile: Intent["profile"]; expect: Intent["expect"]; score: Score; turns: Turn[]; degraded: boolean; error?: string }

async function http(token: string | null, method: string, p: string, body?: unknown): Promise<Response> {
  for (let i = 0; ; i++) {
    const res = await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    if (res.status !== 429 || i >= 5) {
      if (!res.ok) throw new Error(`${method} ${p}: HTTP ${res.status}`);
      return res;
    }
    await sleep(5000 * (i + 1));
  }
}

async function say(token: string, session: { id?: string }, user: string): Promise<{ turn: Turn; replies: string[] }> {
  const res = await http(token, "POST", "/api/chat", { message: user, session_id: session.id });
  const ev = (await res.text()).split("\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)) as ChatEvent);
  let reply = "";
  let replies: string[] = [];
  const tools: string[] = [];
  let done: Extract<ChatEvent, { type: "done" }> | undefined;
  for (const e of ev) {
    if (e.type === "session") session.id = e.session_id;
    else if (e.type === "text") reply += e.delta;
    else if (e.type === "quick_replies") replies = e.options;
    else if (e.type === "tool_result") tools.push(e.call.ok ? e.call.tool : `${e.call.tool}!${e.call.error_code}`);
    else if (e.type === "done") done = e;
    else if (e.type === "error") throw new Error(e.message);
  }
  if (!done) throw new Error("stream ended early");
  const [cart, orders] = await Promise.all([
    http(token, "GET", "/api/cart").then((r) => r.json() as Promise<{ cart: { items: { dish_id: string; quantity: number }[] } }>),
    http(token, "GET", "/api/orders").then((r) => r.json() as Promise<{ orders: OrderOut[] }>),
  ]);
  const lines = (xs: { dish_id: string; quantity: number }[]) => xs.map((x) => ({ dish_id: x.dish_id, quantity: x.quantity }));
  return {
    replies,
    turn: {
      user, reply: reply.trim(), state: done.state, asked: done.asked_clarification, tools, ms: done.ms,
      models: done.usage.models, input_tokens: done.usage.input_tokens, output_tokens: done.usage.output_tokens, list_cost_usd: done.usage.list_cost_usd,
      cart: lines(cart.cart.items),
      orders: orders.orders.map((o) => ({ id: o.id, total_inr: o.total_inr, address: o.address, items: lines(o.items) })),
    },
  };
}

/** The simulated user: says yes to previews, answers a question with its first option, picks the first alternative. */
async function converse(i: Intent): Promise<Turn[]> {
  const { token } = (await (await http(null, "POST", "/api/eval/token", i.profile)).json()) as { token: string };
  const session: { id?: string } = {};
  const turns: Turn[] = [];
  let next: string | null = i.text;
  while (next && turns.length < 6) {
    const { turn, replies } = await say(token, session, next);
    turns.push(turn);
    if (turn.orders.length) break;
    if (turn.state === "PREVIEW_SHOWN") next = "yes";
    else if (replies.length) next = replies[0]!;
    else if (/₹/.test(turn.reply)) next = "the first one please";
    else next = null;
  }
  return turns;
}

async function runOne(i: Intent): Promise<Row> {
  const row = { id: i.id, text: i.text, profile: i.profile, expect: i.expect };
  for (let attempt = 0; ; attempt++) {
    try {
      const turns = await converse(i);
      const degraded = !rules && turns.some((t) => t.models.includes("rules"));
      // The free tier ran out mid-run: wait and redo, so rules-brain answers never count as the LLM's.
      if (degraded && attempt < 3) {
        await sleep(30_000 * (attempt + 1));
        continue;
      }
      return { ...row, turns, degraded, score: score(i, turns) };
    } catch (e) {
      if (attempt < 2) {
        await sleep(3000);
        continue;
      }
      return { ...row, turns: [], degraded: false, error: e instanceof Error ? e.message : String(e), score: { pass: false, checks: {}, violations: [], ordered: false } };
    }
  }
}

const pct = (xs: number[], p: number) => [...xs].sort((x, y) => x - y)[Math.min(xs.length - 1, Math.ceil((p / 100) * xs.length) - 1)] ?? 0;
const avg = (xs: number[]) => (xs.length ? xs.reduce((x, y) => x + y, 0) / xs.length : 0);

function summary(meta: Record<string, unknown>, rows: Row[]): string {
  const turns = rows.flatMap((r) => r.turns);
  const convo = rows.filter((r) => r.turns.length).map((r) => r.turns.reduce((s, t) => s + t.ms, 0));
  const costs = rows.map((r) => r.turns.reduce<number | null>((s, t) => (s === null || t.list_cost_usd === null ? null : s + t.list_cost_usd), 0));
  const clar = rows.filter((r) => r.expect.asks_clarifying_question);
  const over = rows.filter((r) => !r.expect.asks_clarifying_question && r.turns[0]?.asked);
  const bad = rows.filter((r) => !r.score.pass);
  const n = rows.length;
  const p = (k: number, of = n) => `${k}/${of}`;
  return `### Eval run ${String(meta.date)}

Brain: **${String(meta.brain)}**. Models that answered: ${[...new Set(turns.flatMap((t) => t.models))].join(", ") || "none"}. Git \`${String(meta.git)}\`. Target: ${String(meta.target)}. Intents: ${n}.

| Metric | Result |
|---|---|
| Task success (all expected checks pass) | **${p(n - bad.length)}** |
| Constraint violations (allergen, diet, closed, budget) | **${rows.reduce((s, r) => s + r.score.violations.length, 0)}** |
| Orders placed without an explicit yes to a preview | ${rows.filter((r) => r.score.checks.confirmed_before_order === false).length} |
| Conversations that ended in an order | ${p(rows.filter((r) => r.score.ordered).length)} |
| Clarifying question when expected | ${p(clar.filter((r) => r.score.checks.asks_clarifying_question).length, clar.length)} |
| Unnecessary clarifying question | ${over.length} |
| Avg tool calls per conversation | ${avg(rows.map((r) => r.turns.reduce((s, t) => s + t.tools.length, 0))).toFixed(1)} |
| Reply latency p50 / p95 | ${(pct(turns.map((t) => t.ms), 50) / 1000).toFixed(2)} s / ${(pct(turns.map((t) => t.ms), 95) / 1000).toFixed(2)} s |
| Conversation latency p50 / p95 | ${(pct(convo, 50) / 1000).toFixed(2)} s / ${(pct(convo, 95) / 1000).toFixed(2)} s |
| Tokens per conversation (in / out) | ${Math.round(avg(rows.map((r) => r.turns.reduce((s, t) => s + t.input_tokens, 0))))} / ${Math.round(avg(rows.map((r) => r.turns.reduce((s, t) => s + t.output_tokens, 0))))} |
| Cost per conversation | ₹0 paid (free tier); ${costs.some((c) => c === null) ? "list price unknown for a model used" : `$${avg(costs as number[]).toFixed(5)} at list price`} |
| Conversations degraded to the rules brain | ${rows.filter((r) => r.degraded).length} |

Failures:
${bad.length ? bad.map((r) => `- #${r.id} "${r.text}" (${r.profile.diet}, ${r.profile.city}): ${r.error ?? Object.entries(r.score.checks).filter(([, ok]) => !ok).map(([k]) => k).join(", ")}${r.score.note ? `. ${r.score.note}` : ""}`).join("\n") : "- none"}
`;
}

async function main() {
  const git = execSync("git rev-parse --short HEAD", { cwd: root }).toString().trim() + (execSync("git status --porcelain -- apps/server packages", { cwd: root }).toString().trim() ? "+dirty" : "");
  let server: ReturnType<typeof spawn> | null = null;
  if (!a.base) {
    server = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
      cwd: path.join(root, "apps/server"),
      env: { ...process.env, PORT: String(PORT), DATABASE_URL: "", PGLITE_DIR: "memory://", LOG_LEVEL: "error", EVAL_TOKEN_RATE_PER_MIN: "10000", ...(rules ? { GENIE_MODELS: "" } : {}) },
      stdio: "inherit",
    });
  }
  try {
    for (let i = 0; i < 90 && !(await fetch(`${base}/healthz`).then((r) => r.ok, () => false)); i++) await sleep(1000);
    const date = new Date().toISOString().slice(0, 16).replace(":", "");
    const meta = { date, brain: rules ? "rules only (no LLM)" : "LLM chain with rules fallback", git, target: a.base ?? "local server, in-memory Postgres", label: a.label };
    const ids = a.ids?.split(",").map(Number);
    const wanted = intents.filter((i) => !ids || ids.includes(i.id));
    const file = a.resume ? path.resolve(a.resume) : path.join(root, "evals/results", `${date}-${rules ? "rules" : "llm"}.json`);
    const rows: Row[] = a.resume && existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { rows: Row[] }).rows.filter((r) => !r.error && !r.degraded) : [];
    mkdirSync(path.dirname(file), { recursive: true });
    const queue = wanted.filter((i) => !rows.some((r) => r.id === i.id));
    const save = () => writeFileSync(file, JSON.stringify({ meta, rows: [...rows].sort((x, y) => x.id - y.id) }, null, 1));
    await Promise.all(
      Array.from({ length: Number(a.concurrency ?? (rules ? 4 : 1)) }, async () => {
        for (let i = queue.shift(); i; i = queue.shift()) {
          const r = await runOne(i);
          rows.push(r);
          save(); // after every intent, so an interrupted run can resume
          console.log(`${r.score.pass ? "pass" : "FAIL"} #${r.id} ${r.text}${r.degraded ? " [degraded]" : ""}${r.score.pass ? "" : ` → ${r.error ?? JSON.stringify(r.score.checks)}`}`);
        }
      }),
    );
    rows.sort((x, y) => x.id - y.id);
    const md = summary(meta, rows);
    writeFileSync(file.replace(/\.json$/, ".md"), md);
    console.log(`\n${md}\nSaved ${path.relative(root, file)}`);
  } finally {
    server?.kill();
  }
}
await main();
