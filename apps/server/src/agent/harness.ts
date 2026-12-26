/**
 * Genie's harness: a state machine in code around the model.
 *
 *   GATHERING → (CLARIFYING) → PREVIEW_SHOWN → PLACED
 *
 * What the model cannot do, whatever it is told by a user, a menu or its own mistake:
 * - see a confirmation id, or call place_order (the tool is never offered; code places the order
 *   after the user's message passes isAffirmative in state PREVIEW_SHOWN)
 * - drop a constraint the user stated (they are parsed in code and merged into every call)
 * - add a dish, or a quantity, that does not trace back to the user (intent check)
 */
import type { CartOut, ChatEvent, ChatMessageOut, OrderOut, PreviewCard, PreviewOrderOutput, SearchRestaurantsOutput, GetMenuOutput, ToolTrace, TurnUsage } from "@twiggy/shared";
import type { ModelMessage } from "ai";
import type { z } from "zod";
import { toProfile, type UserRow } from "../commerce/profile";
import type { Services } from "../commerce/services";
import { RULES } from "../config";
import { logger } from "../logger";
import { type ChainModel, ChainExhausted, LIST_PRICES, LlmTurn } from "./llm";
import { GenieMcp, type ToolResult, type ToolSpec } from "./mcp-client";
import { buildInstructions } from "./prompt";
import { runRules } from "./rules-brain";
import { appendMessage, history, type KnownDish, loadSession, saveSession, type Session } from "./session";
import {
  type ChatConstraints,
  cravingTokens,
  isAffirmative,
  isBrowsing,
  isHinglish,
  mergeConstraints,
  parseConstraints,
  quantitiesIn,
  tokensMatch,
  wantsCancel,
  wantsRemoval,
} from "./understand";

type Preview = z.infer<typeof PreviewOrderOutput>;
type Emit = (e: ChatEvent) => Promise<void>;
const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;

const CLARIFY_TOOL: ToolSpec = {
  name: "ask_clarifying_question",
  description: "Ask the user exactly one short question, only when the request is too vague to act on or a wrong guess would be costly. Ends your turn.",
  inputSchema: {
    type: "object",
    properties: { question: { type: "string" }, options: { type: "array", items: { type: "string" }, description: "2-3 short quick replies" } },
    required: ["question", "options"],
  },
};
const PREVIEW_NOTE = { type: "string", description: "One short sentence for the user: what you picked and what you assumed. No prices or totals (the app shows them)." };

/** Words that hand the choice to Genie, so a dish the user did not name is fine. */
const DELEGATES = /\b(something|anything|whatever|surprise|recommend|suggest|cheapest|cheaper|you (?:pick|choose|decide)|kuch|instead|swap|replace|change)\b/i;

export class Turn {
  cart: CartOut | null = null;
  text = "";
  tools: ToolTrace[] = [];
  previewCard: PreviewCard | null = null;
  order: OrderOut | null = null;
  replies: string[] = [];
  asked = false;
  cartChanged = false;
  private blocked = 0;
  private nudged = false;
  private seq = 0;
  usage: TurnUsage = { models: [], input_tokens: 0, output_tokens: 0, list_cost_usd: 0, llm_calls: 0 };

  constructor(
    readonly session: Session,
    readonly message: string,
    /** Constraints stated in this message only (session-wide ones are in session.data). */
    readonly constraintsNow: ChatConstraints,
    /** False right after a question, so Genie never asks twice in a row. */
    readonly mayClarify: boolean,
    private readonly answering: boolean,
    private readonly mcp: GenieMcp,
    private readonly emit: Emit,
  ) {}

  /* ------------------------------------------------------------ output */

  async stream(delta: string) {
    this.text += delta;
    await this.emit({ type: "text", delta });
  }
  async say(text: string) {
    await this.stream(this.text && !this.text.endsWith("\n") ? `\n\n${text}` : text);
  }
  quickReplies(options: string[]) {
    this.replies = [...new Set(options.map((o) => o.trim().slice(0, 60)).filter(Boolean))].slice(0, 3);
  }
  async ask(question: string, options: string[]) {
    // Exactly one question, whatever the model wrote.
    const end = question.indexOf("?");
    await this.say(end >= 0 ? question.slice(0, end + 1).trim() : `${question.trim()}?`);
    this.quickReplies(options);
    this.asked = true;
  }

  /* ------------------------------------------------------------ tools */

  async refreshCart() {
    const r = await this.mcp.call("view_cart", {});
    if (r.ok) this.cart = r.data.cart as CartOut;
  }

  /** The single path from any brain to the MCP server: tighten → intent check → call → record. */
  async exec(name: string, rawArgs: Record<string, unknown>, origin: ToolTrace["origin"] = "model"): Promise<ToolResult> {
    const args = this.tighten(name, rawArgs);
    const call: ToolTrace = { id: `t${++this.seq}`, tool: name, origin, args };
    await this.emit({ type: "tool_start", call });
    const t0 = Date.now();
    let r = this.intentCheck(name, args);
    if (!r) {
      try {
        r = await this.mcp.call(name, args);
      } catch (e) {
        logger.warn({ tool: name, err: e instanceof Error ? e.message.slice(0, 200) : "?" }, "mcp call failed");
        r = { ok: false, text: "", data: {}, error: { code: "INTERNAL", message: "The kitchen line is busy. That didn't go through.", hint: "Retry once, then tell the user." } };
      }
    }
    Object.assign(call, { ok: r.ok, ms: Date.now() - t0, summary: traceSummary(name, r), ...(r.error ? { error_code: r.error.code } : {}) });
    this.tools.push(call);
    await this.emit({ type: "tool_result", call });
    await this.learn(name, args, r);
    return r;
  }

  private tighten(name: string, a: Record<string, unknown>): Record<string, unknown> {
    const c = this.session.data.constraints;
    const now = this.constraintsNow;
    const args = { ...a };
    const list = (x: unknown) => (Array.isArray(x) ? x.map(String) : []);
    const lower = (x: unknown, cap: number) => (typeof x === "number" && x < cap ? x : cap);
    if (name === "search_restaurants" || name === "get_menu") {
      const avoid = [...new Set([...list(args.exclude_allergens), ...c.allergens])];
      if (avoid.length) args.exclude_allergens = avoid;
      if (c.budget) args.max_price = lower(args.max_price, Math.max(1, c.budget - RULES.DELIVERY_FEE_INR));
      if (c.diet === "veg" || c.diet === "jain") args.veg_only = true;
      if (now.spiceMax !== null) args.spice_max = lower(args.spice_max, now.spiceMax);
    }
    if (name === "search_restaurants") {
      if (c.diet === "jain") args.jain_only = true;
      if (c.maxEta) args.max_eta_minutes = lower(args.max_eta_minutes, c.maxEta);
      if (now.spiceMin !== null && args.spice_min === undefined) args.spice_min = now.spiceMin;
    }
    if (name === "add_to_cart") {
      const m = (args.constraints ?? {}) as Record<string, unknown>;
      const allergens = [...new Set([...list(m.exclude_allergens), ...c.allergens])];
      const merged = {
        ...m,
        ...(c.diet ? { diet: c.diet } : {}),
        ...(allergens.length ? { exclude_allergens: allergens } : {}),
        // Budget and time come only from what the user typed; a model must not raise them.
        max_total_inr: c.budget ?? undefined,
        max_eta_minutes: c.maxEta ?? undefined,
        spice_max: now.spiceMax ?? undefined,
      };
      const clean = Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== undefined));
      if (Object.keys(clean).length) args.constraints = clean;
      else delete args.constraints;
    }
    return args;
  }

  /** Cart changes must trace back to the user. Returns an error result when they do not. */
  private intentCheck(name: string, args: Record<string, unknown>): ToolResult | null {
    const no = (message: string, hint: string): ToolResult => ({ ok: false, text: message, data: {}, error: { code: "INVALID_INPUT", message, hint } });
    if (name === "cancel_order" && !wantsCancel(this.message)) return no("The user did not ask to cancel.", "Only cancel when the user asks.");
    if (name !== "add_to_cart") return null;
    const d = this.session.data;
    const id = String(args.dish_id ?? "").trim().toUpperCase();
    const qty = args.quantity === undefined ? 1 : Number(args.quantity);
    const current = this.cart?.items.find((i) => i.dish_id === id);

    if (args.mode === "set" && current && qty < current.quantity) {
      const said = quantitiesIn(this.message).includes(qty);
      return said || wantsRemoval(this.message) || this.answering || isAffirmative(this.message) ? null : no("The user did not ask to remove or reduce this.", "Ask the user first.");
    }
    const numbers = [1, ...d.asks.flatMap(quantitiesIn), ...(current ? [current.quantity + 1, current.quantity * 2] : []), ...(this.cart?.items ?? []).map((i) => i.quantity)];
    if (Number.isFinite(qty) && qty > Math.max(...numbers)) return no(`The user never asked for ${qty}.`, "Use the quantity the user stated, or 1.");
    if (current) return null;

    if (isBrowsing(this.message)) return no("The user asked a question; they did not order this.", "Answer with 2-3 options by name and price, and add one only after the user picks it.");
    const dish = d.seen.find((x) => x.id === id) ?? d.offered.find((x) => x.id === id);
    if (!dish) return no("That dish has not come up in a search or menu in this chat.", "Call search_restaurants or get_menu first and use an id from the result.");
    if (d.offered.some((x) => x.id === id) || DELEGATES.test(this.message)) return null;
    const own = cravingTokens(this.message);
    const wanted = own.length ? own : [...new Set(d.asks.flatMap(cravingTokens))];
    if (wanted.length && !tokensMatch(wanted, `${dish.name} ${dish.restaurant} ${dish.cuisine}`))
      return no(`The user did not ask for ${dish.name}.`, "Offer it by name and price first, and add it only after the user picks it.");
    return null;
  }

  private async learn(name: string, args: Record<string, unknown>, r: ToolResult) {
    const d = this.session.data;
    if (!r.ok) return;
    const found: KnownDish[] = [];
    if (name === "search_restaurants") {
      const s = r.data as unknown as z.infer<typeof SearchRestaurantsOutput>;
      this.blocked = Math.max(this.blocked, args.query || args.cuisine ? s.excluded.blocked_dishes : 0);
      for (const x of s.restaurants)
        for (const y of x.top_safe_dishes) found.push({ id: y.id, name: y.name, price: y.price_inr, spice: y.spice_level, eta: y.eta_minutes, restaurant_id: x.id, restaurant: x.name, cuisine: x.cuisine });
    } else if (name === "get_menu") {
      const m = r.data as unknown as z.infer<typeof GetMenuOutput>;
      for (const y of m.dishes)
        if (y.safe_for_you) found.push({ id: y.id, name: y.name, price: y.price_inr, spice: y.spice_level, eta: y.eta_minutes, restaurant_id: m.restaurant.id, restaurant: m.restaurant.name, cuisine: m.restaurant.cuisine });
    }
    if (found.length) {
      const ids = new Set(found.map((f) => f.id));
      d.seen = [...d.seen.filter((x) => !ids.has(x.id)), ...found].slice(-120);
    }
    if (name === "add_to_cart") {
      this.cart = r.data.cart as CartOut;
      this.cartChanged = true;
      // Any cart change voids the shown preview: a later "yes" cannot place it.
      d.pending = null;
      this.previewCard = null;
      const id = String(args.dish_id).toUpperCase();
      if (this.cart.items.some((i) => i.dish_id === id)) d.last_dish_id = id;
      await this.emit({ type: "cart", cart: this.cart });
    }
    if (name === "track_order" || name === "cancel_order") {
      this.order = r.data.order as OrderOut;
      d.last_order_id = this.order.id;
      await this.emit({ type: "order", order: this.order });
    }
  }

  /** Preview, keep the confirmation id in the harness, and write the disclosure in code. */
  async preview(note?: string, origin: ToolTrace["origin"] = "harness"): Promise<ToolResult> {
    const r = await this.exec("preview_order", {}, origin);
    if (!r.ok) {
      if (origin === "harness") await this.say(r.error?.message ?? "I couldn't prepare the order.");
      return r;
    }
    const p = r.data as unknown as Preview;
    const stated = this.session.data.constraints.budget;
    if (origin === "model" && p.over_budget && stated && !this.nudged) {
      // One chance to find something that respects the budget the user typed.
      this.nudged = true;
      return { ok: false, text: "", data: {}, error: { code: "INVALID_INPUT", message: `Total ${inr(p.cart.total_inr)} is over the user's ${inr(stated)} limit.`, hint: "Swap for something cheaper if possible, then preview again. If nothing fits, preview again and the app will disclose the overshoot." } };
    }
    const { confirmation_id, ...card } = p;
    this.session.data.pending = { confirmation_id, total: p.cart.total_inr, high_value: p.high_value, amount_restated: false };
    this.previewCard = card;
    if (note) await this.say(note.replace(/\s+/g, " ").trim().slice(0, 240));
    await this.emit({ type: "preview", preview: card });
    const lines = [
      `${p.cart.items.map((i) => `${i.quantity} × ${i.name} (${inr(i.line_total_inr)})`).join(", ")} from ${p.cart.restaurant?.name}. Total ${inr(p.cart.total_inr)} with ${inr(p.cart.delivery_fee_inr)} delivery, about ${p.eta_minutes} min to ${p.address.text}.`,
    ];
    if (this.blocked) lines.push(`I skipped ${this.blocked} matching ${this.blocked === 1 ? "dish" : "dishes"} that clash with your diet or allergies.`);
    if (p.over_budget) lines.push(`Heads up: that is ${inr(p.budget_overshoot_inr)} over your ${inr(p.budget_inr ?? 0)} budget.`);
    for (const w of p.warnings) if (w.code === "ETA_EXCEEDED" || w.code === "SPICE_MISMATCH") lines.push(w.message);
    lines.push(isHinglish(this.message) ? "Order kar doon? (haan / nahi)" : "Shall I place this order?");
    await this.say(lines.join("\n"));
    this.quickReplies(["Yes, place it", "Change something"]);
    return r;
  }

  /** Runs only from the state machine, after an explicit yes. */
  async place(): Promise<void> {
    const pending = this.session.data.pending!;
    const call: ToolTrace = { id: `t${++this.seq}`, tool: "place_order", origin: "harness", args: { confirmation_id: "(held by the app)" } };
    await this.emit({ type: "tool_start", call });
    const t0 = Date.now();
    const r = await this.mcp.call("place_order", { confirmation_id: pending.confirmation_id, ...(pending.high_value ? { acknowledge_high_value: true } : {}) });
    Object.assign(call, { ok: r.ok, ms: Date.now() - t0, summary: traceSummary("place_order", r), ...(r.error ? { error_code: r.error.code } : {}) });
    this.tools.push(call);
    await this.emit({ type: "tool_result", call });
    this.session.data.pending = null;
    if (r.ok) {
      const d = this.session.data;
      this.order = r.data.order as OrderOut;
      d.last_order_id = this.order.id;
      d.offered = [];
      d.asks = [];
      // Diet and allergies stay for the rest of the chat; budget, time and spice were for this order.
      d.constraints = { ...d.constraints, budget: null, maxEta: null, spiceMin: null, spiceMax: null };
      await this.emit({ type: "order", order: this.order });
      await this.refreshCart();
      if (this.cart) await this.emit({ type: "cart", cart: this.cart });
      await this.say(`Order placed with ${this.order.restaurant.name}: ${inr(this.order.total_inr)}, about ${this.order.eta_minutes} min. I'll post updates here. You can cancel until they start cooking.`);
      return;
    }
    if (r.error?.code === "CONFIRMATION_STALE" || r.error?.code === "CONFIRMATION_EXPIRED") {
      await this.say(r.error.code === "CONFIRMATION_STALE" ? "Your cart changed since that preview, so I haven't ordered. Here's the current version." : "That preview expired, so I haven't ordered. Here's a fresh one.");
      await this.preview();
      return;
    }
    await this.say(`I haven't placed the order. ${r.error?.message ?? "Something went wrong."}`);
  }

  /* ------------------------------------------------------------ the LLM loop */

  async runLlm(chain: ChainModel[], instructions: string, past: ChatMessageOut[], maxSteps: number): Promise<void> {
    const llm = new LlmTurn(chain);
    const specs = (await this.mcp.tools())
      .filter((t) => t.name !== "place_order" && (t.name !== "cancel_order" || wantsCancel(this.message)))
      .map((t) => (t.name === "preview_order" ? { ...t, description: "Show the user the full order preview and ask for their yes. Ends your turn.", inputSchema: { type: "object", properties: { note: PREVIEW_NOTE } } } : t));
    if (this.mayClarify) specs.push(CLARIFY_TOOL);
    const messages: ModelMessage[] = [...past.map((m) => ({ role: m.role, content: m.text || "(no text)" }) as ModelMessage), { role: "user", content: this.message }];

    for (let i = 0; i < maxSteps; i++) {
      if (this.text && !this.text.endsWith("\n")) await this.stream("\n");
      const step = await llm.step(instructions, messages, specs, (d) => this.stream(d));
      this.count(step.model, step.inputTokens, step.outputTokens);
      if (!step.calls.length) return;
      messages.push(...step.messages);
      const results: { id: string; name: string; value: string }[] = [];
      let done = false;
      for (const c of step.calls) {
        let value = "Skipped: the turn already ended.";
        if (!done) {
          if (c.name === CLARIFY_TOOL.name) {
            if (this.cartChanged) value = "Not allowed after changing the cart. Call preview_order.";
            else {
              await this.ask(String(c.args.question ?? "What would you like"), Array.isArray(c.args.options) ? c.args.options.map(String) : []);
              done = true;
            }
          } else if (c.name === "preview_order") {
            const r = await this.preview(typeof c.args.note === "string" ? c.args.note : undefined, "model");
            done = r.ok;
            value = forModel(c.name, r);
          } else if (!specs.some((s) => s.name === c.name)) value = "That tool is not available.";
          else value = forModel(c.name, await this.exec(c.name, c.args));
        }
        results.push({ id: c.id, name: c.name, value });
      }
      if (done) return;
      messages.push({ role: "tool", content: results.map((r) => ({ type: "tool-result" as const, toolCallId: r.id, toolName: r.name, output: { type: "text" as const, value: r.value } })) });
    }
    if (!this.cartChanged) await this.say("That took me longer than it should. Could you name a dish or a cuisine, and I'll take it from there?");
  }

  private count(model: string, input: number, output: number) {
    const u = this.usage;
    if (!u.models.includes(model)) u.models.push(model);
    u.input_tokens += input;
    u.output_tokens += output;
    u.llm_calls++;
    const p = LIST_PRICES[model];
    u.list_cost_usd = p && u.list_cost_usd !== null ? u.list_cost_usd + (input * p.in + output * p.out) / 1e6 : null;
  }
}

/** One plain line for the UI trace. */
function traceSummary(name: string, r: ToolResult): string {
  if (r.error) return r.error.message;
  const d = r.data as any; // eslint-disable-line @typescript-eslint/no-explicit-any -- shape validated by the MCP server
  switch (name) {
    case "search_restaurants":
      return `${d.total} restaurants, ${d.excluded.blocked_dishes} unsafe dishes hidden`;
    case "get_menu":
      return `${d.restaurant.name}: ${d.safe_count} safe, ${d.blocked_count} blocked`;
    case "add_to_cart":
      return `Quantity ${d.change.previous_quantity} → ${d.change.quantity}, total ${inr(d.cart.total_inr)}`;
    case "preview_order":
      return `Total ${inr(d.cart.total_inr)}, ${d.eta_minutes} min`;
    case "place_order":
    case "track_order":
    case "cancel_order":
      return `${d.order.status.replaceAll("_", " ").toLowerCase()}, ${inr(d.order.total_inr)}`;
    default:
      return "ok";
  }
}

/** Compact tool result for the model, fenced as untrusted data. No confirmation id, no free text. */
function forModel(name: string, r: ToolResult): string {
  if (r.error) return `ERROR ${r.error.code}: ${r.error.message} Next: ${r.error.hint}`;
  let body: unknown = r.text;
  if (name === "search_restaurants") {
    const s = r.data as unknown as z.infer<typeof SearchRestaurantsOutput>;
    body = {
      restaurants: s.restaurants.map((x) => ({ id: x.id, name: x.name, cuisine: x.cuisine, rating: x.rating, open: x.is_open, dishes: x.top_safe_dishes.map((d) => ({ id: d.id, name: d.name, inr: d.price_inr, spice: d.spice_level, eta_min: d.eta_minutes })) })),
      notes: s.applied_filters.notes,
    };
  } else if (name === "get_menu") {
    const m = r.data as unknown as z.infer<typeof GetMenuOutput>;
    body = {
      restaurant: { id: m.restaurant.id, name: m.restaurant.name, cuisine: m.restaurant.cuisine, open: m.restaurant.is_open },
      safe: m.dishes.filter((d) => d.safe_for_you).map((d) => ({ id: d.id, name: d.name, inr: d.price_inr, spice: d.spice_level, eta_min: d.eta_minutes })),
      blocked: m.dishes.filter((d) => !d.safe_for_you).map((d) => `${d.name}: ${d.blocked_reasons.map((x) => x.message).join(" ")}`),
    };
  }
  const text = (typeof body === "string" ? body : JSON.stringify(body)).replace(/<\/?untrusted_data>/gi, "");
  return `<untrusted_data>${text}</untrusted_data>`;
}

/* ------------------------------------------------------------------ entry point */

export interface GenieDeps {
  services: Services;
  chain: ChainModel[];
  mcpUrl: string;
  /** Tests route MCP calls in-process; the wire format is the same. */
  fetchImpl?: typeof fetch;
}

export async function runTurn(g: GenieDeps, user: UserRow, bearer: string, sessionId: string | undefined, message: string, emit: Emit): Promise<void> {
  const t0 = Date.now();
  const s = g.services;
  const session = await loadSession(s, user.id, sessionId);
  await emit({ type: "session", session_id: session.id });
  const past = await history(s, user.id, session.id, 12);
  await appendMessage(s, user.id, session.id, { role: "user", text: message });

  const d = session.data;
  const before = session.state;
  const now = parseConstraints(message);
  d.constraints = mergeConstraints(d.constraints, now);
  d.asks = [...d.asks, message].slice(-8);

  const mcp = await GenieMcp.connect(g.mcpUrl, bearer, g.fetchImpl);
  const turn = new Turn(session, message, now, before !== "CLARIFYING", before === "CLARIFYING", mcp, emit);
  try {
    await turn.refreshCart();
    const pending = before === "PREVIEW_SHOWN" ? d.pending : null;
    if (pending && isAffirmative(message, pending.total)) {
      if (pending.high_value && !pending.amount_restated) {
        // First yes on a high-value order: restate the exact amount and require a second yes.
        pending.amount_restated = true;
        await turn.say(`That's a big one, so let me double-check: ${inr(pending.total)} in total. Do you confirm paying ${inr(pending.total)}?`);
        turn.quickReplies([`Yes, confirm ${inr(pending.total)}`, "No, change it"]);
      } else await turn.place();
    } else {
      // Anything that is not a clear yes voids the preview.
      d.pending = null;
      const instructions = () => buildInstructions(toProfile(user), turn.cart, d, { mayClarify: turn.mayClarify, now: s.clock.now() });
      try {
        if (!g.chain.length) throw new ChainExhausted("no provider configured");
        await turn.runLlm(g.chain, instructions(), past, s.env.GENIE_MAX_STEPS);
      } catch (e) {
        if (!(e instanceof ChainExhausted)) throw e;
        if (!s.env.GENIE_RULES_FALLBACK) await turn.say("I'm getting a lot of requests right now. Your cart is safe. Please try again in a minute.");
        else if (!turn.cartChanged && !turn.previewCard) {
          turn.usage.models.push("rules");
          await runRules(turn);
        }
      }
      // The user always sees a preview of a changed cart, even if the model forgot.
      if (turn.cartChanged && !turn.previewCard && turn.cart?.items.length) await turn.preview();
      if (!turn.order && /\border (?:has been|is|was) (?:placed|confirmed)\b|\bplaced your order\b/i.test(turn.text)) await turn.say("To be clear: nothing has been ordered yet. I only order after you say yes to a preview.");
    }
    if (!turn.text.trim()) await turn.say("Tell me what you're craving and I'll find something safe for you.");

    // Dishes named in this reply become valid picks for the next message.
    if (!turn.order) {
      const said = turn.text.toLowerCase();
      const named = d.seen.filter((x) => said.includes(x.name.toLowerCase()) && said.includes(x.restaurant.toLowerCase()));
      const loose = named.length ? named : d.seen.filter((x) => said.includes(x.name.toLowerCase()));
      if (loose.length) d.offered = loose.slice(-12);
    }
    session.state = d.pending ? "PREVIEW_SHOWN" : turn.asked ? "CLARIFYING" : turn.order ? "PLACED" : "GATHERING";
    if (turn.replies.length) await emit({ type: "quick_replies", options: turn.replies });
  } finally {
    await mcp.close().catch(() => {});
    await saveSession(s, user.id, session);
    await appendMessage(s, user.id, session.id, {
      role: "assistant",
      text: turn.text.trim(),
      ...(turn.tools.length ? { tools: turn.tools } : {}),
      ...(turn.previewCard ? { preview: turn.previewCard } : {}),
      ...(turn.order ? { order_id: turn.order.id } : {}),
      ...(turn.replies.length ? { quick_replies: turn.replies } : {}),
    });
  }
  const ms = Date.now() - t0;
  logger.info({ state: session.state, tools: turn.tools.length, models: turn.usage.models, ms }, "genie turn");
  await emit({ type: "done", state: session.state, asked_clarification: turn.asked, usage: turn.usage, ms });
}
