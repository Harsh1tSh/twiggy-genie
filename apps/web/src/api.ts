import type { CartOut, ChatEvent, ChatMessageOut, ErrorBody, OrderOut, Profile, Suggestions } from "@twiggy/shared";

const BASE = (import.meta.env.VITE_API_URL ?? "http://localhost:8787").replace(/\/$/, "");
const KEY = "twiggy.token";

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

// Token in a header, not a cookie: works in private windows and with third-party cookies blocked.
let token: string | null = null;
try {
  token = localStorage.getItem(KEY);
} catch {
  /* storage blocked: stay signed in for this tab only */
}
export const getToken = () => token;
export function setToken(t: string | null) {
  token = t;
  try {
    if (t) localStorage.setItem(KEY, t);
    else localStorage.removeItem(KEY);
  } catch {
    /* same as above */
  }
}

async function raw(path: string, init: RequestInit = {}): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(BASE + path, { ...init, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  } catch {
    throw new ApiError("OFFLINE", "Can't reach Twiggy. The server may be waking up, so try again in a few seconds.", 0);
  }
  if (!res.ok) {
    const e = ((await res.json().catch(() => null)) as { error?: ErrorBody } | null)?.error;
    throw new ApiError(e?.code ?? "INTERNAL", e?.message ?? "Something went wrong. Please try again.", res.status);
  }
  return res;
}
const json = async <T>(path: string, method = "GET", body?: unknown): Promise<T> => (await raw(path, { method, body: body === undefined ? undefined : JSON.stringify(body) })).json() as Promise<T>;

type Auth = { token: string; profile: Profile };
export const api = {
  wake: () => raw("/healthz").catch(() => null),
  demo: (p: { diet: string; allergens: string[]; city: string; budget: number }) => json<Auth>("/api/eval/token", "POST", p),
  login: (email: string, password: string) => json<Auth>("/api/auth/login", "POST", { email, password }),
  signup: (b: Record<string, unknown>) => json<Auth>("/api/auth/signup", "POST", b),
  logout: () => json("/api/auth/logout", "POST").catch(() => null),
  me: () => json<{ profile: Profile }>("/api/me"),
  saveProfile: (b: Record<string, unknown>) => json<{ profile: Profile }>("/api/me", "PATCH", b),
  cart: () => json<{ cart: CartOut }>("/api/cart"),
  clearCart: () => json<{ cart: CartOut }>("/api/cart", "DELETE"),
  setQty: (dish_id: string, quantity: number) => json<{ cart: CartOut }>("/api/cart/items", "POST", { dish_id, quantity, mode: "set" }),
  orders: () => json<{ orders: OrderOut[] }>("/api/orders"),
  cancel: (id: string) => json<{ order: OrderOut }>(`/api/orders/${id}/cancel`, "POST", {}),
  suggestions: () => json<Suggestions>("/api/chat/suggestions"),
  history: (id: string) => json<{ session_id: string | null; messages: ChatMessageOut[] }>(`/api/chat/history?session_id=${encodeURIComponent(id)}`),
};

/** Reads an SSE response body. EventSource cannot send an Authorization header, so we use fetch. */
async function* sse(res: Response): AsyncGenerator<{ event: string; data: string }> {
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buf += value;
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const field = (k: string) => block.split("\n").filter((l) => l.startsWith(`${k}:`)).map((l) => l.slice(k.length + 1).trim()).join("\n");
      yield { event: field("event"), data: field("data") };
    }
  }
}

export async function* chat(message: string, session_id: string | null): AsyncGenerator<ChatEvent> {
  const res = await raw("/api/chat", { method: "POST", body: JSON.stringify({ message, ...(session_id ? { session_id } : {}) }) });
  for await (const m of sse(res)) if (m.data) yield JSON.parse(m.data) as ChatEvent;
}

/** Follows an order until it is delivered or cancelled, reconnecting if the stream drops. */
export function followOrder(id: string, onChange: (o: OrderOut) => void): () => void {
  const stop = new AbortController();
  void (async () => {
    for (let attempt = 0; attempt < 30 && !stop.signal.aborted; attempt++) {
      try {
        const res = await raw(`/api/orders/${id}/events`, { signal: stop.signal });
        for await (const m of sse(res)) {
          if (m.event !== "status") continue;
          attempt = 0;
          const { order } = JSON.parse(m.data) as { order: OrderOut };
          onChange(order);
          if (order.status === "DELIVERED" || order.status === "CANCELLED") return;
        }
      } catch {
        /* retry below */
      }
      await new Promise((r) => setTimeout(r, Math.min(10_000, 1000 * (attempt + 1))));
    }
  })();
  return () => stop.abort();
}
