/** Provider chain: one model call per step, with timeout, one retry and fallback to the next model. */
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { jsonSchema, type LanguageModel, type ModelMessage, streamText, tool, type ToolSet } from "ai";
import type { Env } from "../config";
import { logger } from "../logger";
import type { ToolSpec } from "./mcp-client";

export interface ChainModel {
  id: string;
  model: LanguageModel;
}

/** Paid list price, USD per 1M tokens, read from the providers' pricing pages on 2026-12-26. */
export const LIST_PRICES: Record<string, { in: number; out: number }> = {
  "gemini-3.8-flash": { in: 0.75, out: 3.75 }, // rises to 1.50 / 7.50 on 2027-01-01
  "gemini-3.6-flash": { in: 0.75, out: 3.75 },
  "gemini-3.5-flash-lite": { in: 0.3, out: 2.5 },
  "openai/gpt-oss-120b": { in: 0.33, out: 0.71 },
  "openai/gpt-oss-20b": { in: 0.17, out: 0.36 },
};

export function buildChain(env: Env): ChainModel[] {
  const out: ChainModel[] = [];
  for (const entry of env.GENIE_MODELS.split(",").map((x) => x.trim()).filter(Boolean)) {
    const i = entry.indexOf(":");
    const provider = entry.slice(0, i);
    const id = entry.slice(i + 1);
    if (provider === "google" && env.GOOGLE_GENERATIVE_AI_API_KEY) out.push({ id, model: createGoogleGenerativeAI({ apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY })(id) });
    else if (provider === "groq" && env.GROQ_API_KEY) out.push({ id, model: createGroq({ apiKey: env.GROQ_API_KEY })(id) });
    else if (provider === "openrouter" && env.OPENROUTER_API_KEY)
      out.push({ id, model: createOpenAICompatible({ name: "openrouter", baseURL: "https://openrouter.ai/api/v1", apiKey: env.OPENROUTER_API_KEY })(id) });
  }
  return out;
}

export interface StepResult {
  model: string;
  text: string;
  calls: { id: string; name: string; args: Record<string, unknown> }[];
  messages: ModelMessage[];
  inputTokens: number;
  outputTokens: number;
}

export class ChainExhausted extends Error {}

/** One conversation turn's view of the chain. Sticks to the first model that answers. */
export class LlmTurn {
  private index = 0;
  constructor(private readonly chain: ChainModel[]) {}

  async step(instructions: string, messages: ModelMessage[], specs: ToolSpec[], onText: (delta: string) => Promise<void>): Promise<StepResult> {
    const tools: ToolSet = Object.fromEntries(specs.map((t) => [t.name, tool({ description: t.description, inputSchema: jsonSchema(t.inputSchema as never) })]));
    for (; this.index < this.chain.length; this.index++) {
      const m = this.chain[this.index]!;
      let text = "";
      try {
        const result = streamText({
          model: m.model,
          instructions,
          messages,
          tools,
          temperature: 0.2,
          maxOutputTokens: 1500,
          maxRetries: 1,
          abortSignal: AbortSignal.timeout(30_000),
          onError: () => {}, // surfaced through the stream below
        });
        const calls: StepResult["calls"] = [];
        for await (const part of result.stream) {
          if (part.type === "text-delta") {
            text += part.text;
            await onText(part.text);
          } else if (part.type === "tool-call") calls.push({ id: part.toolCallId, name: part.toolName, args: (part.input ?? {}) as Record<string, unknown> });
          else if (part.type === "error") throw part.error instanceof Error ? part.error : new Error(String(part.error));
          else if (part.type === "abort") throw new Error("timeout");
        }
        if (!text.trim() && !calls.length) throw new Error("empty response");
        const usage = await result.usage;
        return { model: m.id, text, calls, messages: (await result.response).messages as ModelMessage[], inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0 };
      } catch (e) {
        // Message only: provider errors can embed request bodies.
        logger.warn({ model: m.id, err: (e instanceof Error ? e.message : String(e)).slice(0, 200) }, "model failed, trying next");
        if (text) await onText("\n");
      }
    }
    throw new ChainExhausted("no model available");
  }
}
