import { type ChatEvent, ChatRequestSchema } from "@twiggy/shared";
import { streamSSE } from "hono/streaming";
import { AppError } from "../commerce/errors";
import { suggestions } from "../commerce/memory";
import type { AppExtras } from "../http/app";
import { RateLimiter } from "../http/ratelimit";
import { logger } from "../logger";
import { type GenieDeps, runTurn } from "./harness";
import { history, loadSession } from "./session";

export function agentRoutes(deps: Omit<GenieDeps, "services">): NonNullable<AppExtras["mountAgent"]> {
  const perUser = new RateLimiter(30, 60_000);
  /** One turn at a time per user: two concurrent turns could interleave cart edits and a yes. */
  const busy = new Set<string>();

  return (app, s, auth) => {
    app.post("/api/chat", async (c) => {
      const user = await auth(c);
      if (!perUser.take(user.id)) throw new AppError("RATE_LIMITED", "You're sending messages very fast.", "Wait a minute and try again.");
      const p = ChatRequestSchema.safeParse(await c.req.json().catch(() => null));
      if (!p.success) throw new AppError("INVALID_INPUT", "Send a message of 1 to 1000 characters.", 'Body: {"message": "...", "session_id": "..."}');
      if (busy.has(user.id)) throw new AppError("RATE_LIMITED", "Genie is still answering your last message.", "Wait for the reply to finish.");
      busy.add(user.id);
      const bearer = c.req.header("Authorization")!;
      return streamSSE(c, async (stream) => {
        const emit = (e: ChatEvent) => stream.writeSSE({ event: e.type, data: JSON.stringify(e) });
        try {
          await runTurn({ ...deps, services: s }, user, bearer, p.data.session_id, p.data.message, emit);
        } catch (e) {
          logger.error({ err: e instanceof Error ? e.message.slice(0, 200) : "?" }, "genie turn failed");
          await emit({ type: "error", message: "Something went wrong on our side. Nothing was ordered. Please try again." });
        } finally {
          busy.delete(user.id);
        }
      });
    });
    app.get("/api/chat/history", async (c) => {
      const user = await auth(c);
      const id = c.req.query("session_id");
      if (!id) return c.json({ session_id: null, messages: [] });
      const session = await loadSession(s, user.id, id);
      return c.json({ session_id: session.id, messages: await history(s, user.id, session.id, 60) });
    });
    app.get("/api/chat/suggestions", async (c) => c.json(await suggestions(s, await auth(c))));
  };
}
