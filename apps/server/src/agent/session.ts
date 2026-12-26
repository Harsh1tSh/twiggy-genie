import type { AgentState, ChatMessageOut } from "@twiggy/shared";
import { and, desc, eq } from "drizzle-orm";
import { randomId } from "../auth/crypto";
import type { Services } from "../commerce/services";
import { chatMessages, chatSessions } from "../db/schema";
import { type ChatConstraints, NO_CONSTRAINTS } from "./understand";

export interface KnownDish {
  id: string;
  name: string;
  price: number;
  spice: number;
  eta: number;
  restaurant_id: string;
  restaurant: string;
  cuisine: string;
}

/** Harness-only state. The confirmation id lives here and is never put in the model's context. */
export interface SessionData {
  constraints: ChatConstraints;
  /** Dishes Genie named to the user in the previous reply. */
  offered: KnownDish[];
  /** Safe dishes returned by tools in this conversation (most recent last, capped). */
  seen: KnownDish[];
  pending: { confirmation_id: string; total: number; high_value: boolean; amount_restated: boolean } | null;
  last_order_id: string | null;
  last_dish_id: string | null;
  /** User messages since the last order: the evidence for the intent check. */
  asks: string[];
}
export const emptySession = (): SessionData => ({ constraints: NO_CONSTRAINTS, offered: [], seen: [], pending: null, last_order_id: null, last_dish_id: null, asks: [] });

export interface Session {
  id: string;
  state: AgentState;
  data: SessionData;
}

export async function loadSession(s: Services, userId: string, id?: string): Promise<Session> {
  if (id) {
    const [row] = await s.db.select().from(chatSessions).where(and(eq(chatSessions.id, id), eq(chatSessions.userId, userId))).limit(1);
    if (row) return { id: row.id, state: row.state as AgentState, data: { ...emptySession(), ...(row.stateData as Partial<SessionData>) } };
  }
  // An unknown id, or another user's, silently becomes a new session: existence never leaks.
  const fresh = randomId("chs", 12);
  await s.db.insert(chatSessions).values({ id: fresh, userId, state: "GATHERING", stateData: emptySession(), createdAt: s.clock.now(), updatedAt: s.clock.now() });
  return { id: fresh, state: "GATHERING", data: emptySession() };
}

export async function saveSession(s: Services, userId: string, x: Session) {
  await s.db
    .update(chatSessions)
    .set({ state: x.state, stateData: x.data, updatedAt: s.clock.now() })
    .where(and(eq(chatSessions.id, x.id), eq(chatSessions.userId, userId)));
}

export async function appendMessage(s: Services, userId: string, sessionId: string, m: ChatMessageOut) {
  await s.db.insert(chatMessages).values({ sessionId, userId, role: m.role, content: m, createdAt: s.clock.now() });
}

export async function history(s: Services, userId: string, sessionId: string, limit: number): Promise<ChatMessageOut[]> {
  const rows = await s.db
    .select({ content: chatMessages.content })
    .from(chatMessages)
    .where(and(eq(chatMessages.sessionId, sessionId), eq(chatMessages.userId, userId)))
    .orderBy(desc(chatMessages.id))
    .limit(limit);
  return rows.reverse().map((r) => r.content as ChatMessageOut);
}
