/** Contract between the Genie agent (server) and the web app: SSE events of POST /api/chat. */
import { z } from "zod";
import type { CartOut, OrderOut, PreviewOrderOutput } from "./tools";

export const ChatRequestSchema = z.object({
  session_id: z.string().max(80).optional(),
  message: z.string().trim().min(1).max(1000),
});

export const AGENT_STATES = ["GATHERING", "CLARIFYING", "PREVIEW_SHOWN", "PLACED"] as const;
export type AgentState = (typeof AGENT_STATES)[number];

/** What the UI may see of a preview. The confirmation id stays in the harness. */
export type PreviewCard = Omit<z.infer<typeof PreviewOrderOutput>, "confirmation_id">;

export interface ToolTrace {
  id: string;
  tool: string;
  /** "model" = the LLM asked for it; "harness" = code ran it (auto preview, placement after a yes). */
  origin: "model" | "harness";
  args: Record<string, unknown>;
  ok?: boolean;
  error_code?: string;
  summary?: string;
  ms?: number;
}

export interface TurnUsage {
  models: string[];
  input_tokens: number;
  output_tokens: number;
  /** Tokens at the paid list price. Free tiers cost 0. null when a model has no known price. */
  list_cost_usd: number | null;
  llm_calls: number;
}

export type ChatEvent =
  | { type: "session"; session_id: string }
  | { type: "text"; delta: string }
  | { type: "tool_start"; call: ToolTrace }
  | { type: "tool_result"; call: ToolTrace }
  | { type: "cart"; cart: CartOut }
  | { type: "preview"; preview: PreviewCard }
  | { type: "quick_replies"; options: string[] }
  | { type: "order"; order: OrderOut }
  | { type: "done"; state: AgentState; asked_clarification: boolean; usage: TurnUsage; ms: number }
  | { type: "error"; message: string };

/** Persisted chat message, as returned by GET /api/chat/history. */
export interface ChatMessageOut {
  role: "user" | "assistant";
  text: string;
  tools?: ToolTrace[];
  preview?: PreviewCard;
  order_id?: string;
  quick_replies?: string[];
}

export interface Suggestions {
  greeting: string;
  usual: { restaurant: string; dish: string; price_inr: number; prompt: string } | null;
  popular: { restaurant: string; dish: string; price_inr: number; eta_minutes: number; prompt: string }[];
}
