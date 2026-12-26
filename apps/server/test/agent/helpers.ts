import type { ChatEvent } from "@twiggy/shared";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type { ChainModel } from "../../src/agent/llm";
import { agentRoutes } from "../../src/agent/routes";
import { makeTestCtx, type TestCtx } from "../helpers";

/** A test server whose Genie talks to the same app's /mcp (in-process fetch, real wire format). */
export async function makeAgentCtx(chain: ChainModel[] = [], env: Record<string, string> = {}): Promise<TestCtx> {
  const ref: { t?: TestCtx } = {};
  const fetchImpl = ((url: URL | string, init?: RequestInit) => Promise.resolve(ref.t!.app.request(new URL(String(url)).pathname, init))) as typeof fetch;
  ref.t = await makeTestCtx(env, { mountAgent: agentRoutes({ chain, mcpUrl: "http://test.local/mcp", fetchImpl }) });
  return ref.t;
}

export interface Reply {
  events: ChatEvent[];
  text: string;
  tools: string[];
  session: string;
  get<T extends ChatEvent["type"]>(type: T): Extract<ChatEvent, { type: T }> | undefined;
}

export function chat(t: TestCtx, token: string) {
  let session: string | undefined;
  return async (message: string): Promise<Reply> => {
    const res = await t.app.request("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ message, session_id: session }),
    });
    if (res.status !== 200) throw new Error(`chat ${res.status}: ${await res.text()}`);
    const events = (await res.text())
      .split("\n")
      .filter((l) => l.startsWith("data: "))
      .map((l) => JSON.parse(l.slice(6)) as ChatEvent);
    session = (events.find((e) => e.type === "session") as { session_id: string }).session_id;
    return {
      events,
      session,
      text: events.map((e) => (e.type === "text" ? e.delta : "")).join(""),
      tools: events.flatMap((e) => (e.type === "tool_result" ? [`${e.call.tool}${e.call.ok ? "" : `!${e.call.error_code}`}`] : [])),
      get: (type) => events.find((e) => e.type === type) as never,
    };
  };
}

type Scripted = { text?: string; call?: [string, Record<string, unknown>] };
/** A model that plays a script: each item is one step. A function sees the full prompt. */
export function scripted(steps: (Scripted | ((prompt: string) => Scripted))[]) {
  const prompts: string[] = [];
  const toolNames: string[][] = [];
  let i = 0;
  const model = new MockLanguageModelV4({
    doStream: async (o) => {
      const prompt = JSON.stringify(o.prompt);
      prompts.push(prompt);
      toolNames.push((o.tools ?? []).map((x) => x.name));
      const raw = steps[i++] ?? { text: "ok" };
      const s = typeof raw === "function" ? raw(prompt) : raw;
      const id = `c${i}`;
      return {
        stream: simulateReadableStream({
          chunks: [
            ...(s.text ? [{ type: "text-start", id }, { type: "text-delta", id, delta: s.text }, { type: "text-end", id }] : []),
            ...(s.call ? [{ type: "tool-call", toolCallId: id, toolName: s.call[0], input: JSON.stringify(s.call[1]) }] : []),
            {
              type: "finish",
              finishReason: { unified: s.call ? "tool-calls" : "stop", raw: undefined },
              usage: { inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 10, text: 10, reasoning: undefined } },
            },
          ] as never,
        }),
      };
    },
  });
  return { chain: [{ id: "gemini-3.8-flash", model }] as ChainModel[], prompts, toolNames, load: (next: typeof steps) => ((steps = next), (i = 0)) };
}

export const failing: ChainModel = {
  id: "always-429",
  model: new MockLanguageModelV4({
    doStream: async () => {
      throw new Error("429 rate limited");
    },
  }),
};
