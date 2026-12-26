import type { CartOut, OrderOut, OrderStatus, PreviewCard, Profile, Suggestions, ToolTrace } from "@twiggy/shared";
import { CITIES } from "@twiggy/shared";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, chat, followOrder } from "./api";
import { ALLERGEN_LABEL, AllergenPicker, DIET_LABEL, inr, Mark, OrderTwig, Sheet, STATUS_LABEL, VegMark } from "./bits";
import { useVoice } from "./voice";

interface Msg {
  id: number;
  role: "user" | "genie" | "update";
  text: string;
  tools: ToolTrace[];
  preview?: PreviewCard;
  orderId?: string;
  streaming?: boolean;
  failed?: boolean;
}
let nextId = 1;
const CHAT_KEY = "twiggy.chat";
const UPDATE: Partial<Record<OrderStatus, (o: OrderOut) => string>> = {
  ACCEPTED: (o) => `${o.restaurant.name} accepted your order.`,
  PREPARING: (o) => `${o.restaurant.name} started cooking. It can’t be cancelled any more.`,
  OUT_FOR_DELIVERY: () => "Your food is on its way.",
  DELIVERED: () => "Delivered. Enjoy your meal!",
};

export function Workspace({ profile, onProfile, onLeave }: { profile: Profile; onProfile: (p: Profile) => void; onLeave: () => void }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [cart, setCart] = useState<CartOut | null>(null);
  const [orders, setOrders] = useState<Record<string, OrderOut>>({});
  const [replies, setReplies] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [ideas, setIdeas] = useState<Suggestions | null>(null);
  const [sheet, setSheet] = useState<"profile" | "orders" | "cart" | null>(null);
  const [spoken, setSpoken] = useState("");
  const session = useRef<string | null>(sessionStorage.getItem(CHAT_KEY));
  const stops = useRef(new Map<string, () => void>());
  const statuses = useRef(new Map<string, OrderStatus>());
  const end = useRef<HTMLDivElement>(null);
  const voice = useVoice((text) => void send(text));

  const fail = useCallback((e: unknown) => {
    if (e instanceof ApiError && e.status === 401) onLeave();
  }, [onLeave]);

  const follow = useCallback((id: string) => {
    if (stops.current.has(id)) return;
    stops.current.set(id, followOrder(id, (o) => {
      const before = statuses.current.get(o.id);
      statuses.current.set(o.id, o.status);
      setOrders((x) => ({ ...x, [o.id]: o }));
      const say = before && before !== o.status ? UPDATE[o.status]?.(o) : undefined;
      if (say) {
        setMsgs((x) => [...x, { id: nextId++, role: "update", text: say, tools: [] }]);
        setSpoken(say);
      }
    }));
  }, []);

  useEffect(() => {
    api.cart().then((r) => setCart(r.cart), fail);
    api.suggestions().then(setIdeas, () => {});
    if (session.current)
      api.history(session.current).then((h) => {
        setMsgs(h.messages.map((m) => ({ id: nextId++, role: m.role === "user" ? "user" : "genie", text: m.text, tools: m.tools ?? [], preview: m.preview, orderId: m.order_id })));
        setReplies(h.messages.at(-1)?.quick_replies ?? []);
        for (const m of h.messages) if (m.order_id) follow(m.order_id);
      }, () => {});
    const map = stops.current;
    return () => {
      map.forEach((stop) => stop());
      map.clear();
    };
  }, [fail, follow]);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [msgs, replies]);

  async function send(text: string) {
    const message = text.trim();
    if (!message || busy) return;
    voice.hush();
    setBusy(true);
    setReplies([]);
    const id = nextId++;
    setMsgs((x) => [...x, { id: nextId++, role: "user", text: message, tools: [] }, { id, role: "genie", text: "", tools: [], streaming: true }]);
    const patch = (f: (m: Msg) => Msg) => setMsgs((x) => x.map((m) => (m.id === id ? f(m) : m)));
    let full = "";
    try {
      for await (const e of chat(message, session.current)) {
        if (e.type === "session") {
          session.current = e.session_id;
          sessionStorage.setItem(CHAT_KEY, e.session_id);
        } else if (e.type === "text") {
          full += e.delta;
          patch((m) => ({ ...m, text: m.text + e.delta }));
        } else if (e.type === "tool_start") patch((m) => ({ ...m, tools: [...m.tools, e.call] }));
        else if (e.type === "tool_result") patch((m) => ({ ...m, tools: m.tools.map((t) => (t.id === e.call.id ? e.call : t)) }));
        else if (e.type === "cart") setCart(e.cart);
        else if (e.type === "preview") patch((m) => ({ ...m, preview: e.preview }));
        else if (e.type === "quick_replies") setReplies(e.options);
        else if (e.type === "order") {
          setOrders((x) => ({ ...x, [e.order.id]: e.order }));
          statuses.current.set(e.order.id, e.order.status);
          patch((m) => ({ ...m, orderId: e.order.id }));
          follow(e.order.id);
        } else if (e.type === "error") {
          full = e.message;
          patch((m) => ({ ...m, text: e.message, failed: true }));
        }
      }
      setSpoken(full);
      voice.speak(full);
    } catch (e) {
      fail(e);
      patch((m) => ({ ...m, text: `${m.text}\n${e instanceof ApiError ? e.message : "The connection dropped. Check your cart before trying again."}`.trim(), failed: true }));
    } finally {
      patch((m) => ({ ...m, streaming: false, tools: m.tools.map((t) => (t.ok === undefined ? { ...t, ok: false, summary: "No answer" } : t)) }));
      setBusy(false);
    }
  }
  async function setQty(dish: string, n: number) {
    try {
      setCart((await api.setQty(dish, n)).cart);
    } catch (e) {
      fail(e);
      setSpoken(e instanceof Error ? e.message : "");
    }
  }
  async function cancel(id: string) {
    try {
      const { order } = await api.cancel(id);
      statuses.current.set(id, order.status);
      setOrders((x) => ({ ...x, [id]: order }));
    } catch (e) {
      const text = e instanceof Error ? e.message : "Couldn't cancel.";
      setMsgs((x) => [...x, { id: nextId++, role: "update", text, tools: [] }]);
    }
  }
  function newChat() {
    session.current = null;
    sessionStorage.removeItem(CHAT_KEY);
    setMsgs([]);
    setReplies([]);
    // An emptied cart still carries what was said in the old chat ("no peanuts"). A new chat drops it.
    if (!cart?.items.length) api.clearCart().then((r) => setCart(r.cart), fail);
    api.suggestions().then(setIdeas, () => {});
  }

  // Each order shows one card, on the latest message that mentions it.
  const cardAt = new Map(msgs.filter((m) => m.orderId).map((m) => [m.orderId!, m.id]));
  const ticket = <Ticket cart={cart} busy={busy} onQty={setQty} onCheckout={() => { setSheet(null); void send("Show me my cart"); }} />;

  return (
    <div className="grid h-dvh grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_24rem]">
      <header className="col-span-full flex items-center justify-between gap-3 bg-ink px-3 py-3 text-paper sm:px-6">
        <Mark />
        <nav className="flex items-center text-sm font-semibold sm:gap-2" aria-label="Account">
          <button className="rounded-full px-2.5 py-2 hover:bg-paper/10 sm:px-3" onClick={newChat} disabled={busy}>New chat</button>
          <button className="rounded-full px-2.5 py-2 hover:bg-paper/10 sm:px-3" onClick={() => setSheet("orders")}>Orders</button>
          <button className="rounded-full px-2.5 py-2 hover:bg-paper/10 sm:px-3" onClick={() => setSheet("profile")}>Profile</button>
          <button className="hidden rounded-full px-2.5 py-2 hover:bg-paper/10 sm:px-3 sm:block" onClick={onLeave}>Log out</button>
        </nav>
      </header>

      <main className="on-field flex min-h-0 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto px-4 sm:px-8" data-testid="messages">
          <div className="mx-auto flex min-h-full max-w-2xl flex-col gap-5 py-6">
            {msgs.length === 0 && <Empty profile={profile} ideas={ideas} onPick={(t) => void send(t)} />}
            {msgs.map((m) => (
              <Bubble key={m.id} m={m} order={m.orderId && cardAt.get(m.orderId) === m.id ? orders[m.orderId] : undefined} onCancel={cancel} />
            ))}
            <div ref={end} />
          </div>
        </div>

        <div className="border-t border-line bg-field px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-8">
          <div className="mx-auto max-w-2xl">
            {replies.length > 0 && !busy && (
              <div className="mb-3 flex flex-wrap gap-2" aria-label="Suggested replies" role="group">
                {replies.map((r, i) => (
                  <button key={r} className={i === 0 ? "btn-main py-2" : "btn-line bg-paper py-2"} onClick={() => void send(r)}>{r}</button>
                ))}
              </div>
            )}
            <Composer busy={busy} voice={voice} onSend={(t) => void send(t)} />
            {!!cart?.items.length && (
              <button className="btn-dark mt-3 w-full justify-between lg:hidden" onClick={() => setSheet("cart")}>
                <span>View cart, {cart.item_count} {cart.item_count === 1 ? "item" : "items"}</span><span>{inr(cart.total_inr)}</span>
              </button>
            )}
          </div>
        </div>
        <p className="sr-only" aria-live="polite">{spoken}</p>
      </main>

      <aside className="on-field hidden min-h-0 overflow-y-auto border-l border-line p-6 lg:block" aria-label="Cart">{ticket}</aside>

      {sheet === "cart" && <Sheet title="Your cart" onClose={() => setSheet(null)}>{ticket}</Sheet>}
      {sheet === "orders" && <Orders onClose={() => setSheet(null)} onAgain={(t) => { setSheet(null); void send(t); }} />}
      {sheet === "profile" && <ProfileSheet profile={profile} onClose={() => setSheet(null)} onLeave={onLeave} onSaved={(p) => { onProfile(p); setSheet(null); api.cart().then((r) => setCart(r.cart), fail); api.suggestions().then(setIdeas, () => {}); }} />}
    </div>
  );
}

function Empty({ profile, ideas, onPick }: { profile: Profile; ideas: Suggestions | null; onPick: (t: string) => void }) {
  const avoid = profile.allergens.map((a) => ALLERGEN_LABEL[a]!.toLowerCase());
  return (
    <div className="rise my-auto py-6">
      <h1 className="text-4xl font-bold sm:text-5xl">{ideas?.greeting ?? "What are you craving?"}</h1>
      <p className="mt-3 max-w-lg text-lg text-moss">
        I’m only looking at {DIET_LABEL[profile.diet].toLowerCase()} food in {profile.city}{avoid.length ? `, with no ${avoid.join(" or ")}` : ""}.
      </p>
      <ul className="mt-7 grid gap-2">
        {ideas?.usual && <Idea title={`Your usual: ${ideas.usual.dish}`} sub={`${ideas.usual.restaurant}, ${inr(ideas.usual.price_inr)}`} main onClick={() => onPick(ideas.usual!.prompt)} />}
        {ideas?.popular.map((p) => <Idea key={p.prompt} title={p.dish} sub={`${p.restaurant}, ${inr(p.price_inr)}, about ${p.eta_minutes} min`} onClick={() => onPick(p.prompt)} />)}
        <Idea title="Something spicy under ₹300" sub="in 45 minutes" onClick={() => onPick("Something spicy under ₹300, within 45 minutes")} />
        <Idea title="Kuch teekha khana hai" sub="Hinglish works too" onClick={() => onPick("Kuch teekha khana hai")} />
      </ul>
    </div>
  );
}
function Idea({ title, sub, onClick, main }: { title: string; sub: string; onClick: () => void; main?: boolean }) {
  return (
    <li>
      <button onClick={onClick} className={`flex w-full flex-wrap items-baseline justify-between gap-x-4 rounded-2xl px-4 py-3 text-left transition-colors ${main ? "bg-haldi hover:bg-[#ffc44d]" : "bg-paper hover:bg-white"}`}>
        <span className="font-semibold">{title}</span><span className={`text-sm ${main ? "text-ink/80" : "text-moss"}`}>{sub}</span>
      </button>
    </li>
  );
}

function Bubble({ m, order, onCancel }: { m: Msg; order?: OrderOut; onCancel: (id: string) => void }) {
  if (m.role === "user") return <p className="rise ml-auto max-w-[85%] rounded-3xl rounded-br-md bg-ink px-4 py-2.5 whitespace-pre-wrap text-paper">{m.text}</p>;
  if (m.role === "update") return <p className="rise text-center text-sm font-semibold text-leaf">{m.text}</p>;
  return (
    <div className="rise flex flex-col gap-3" data-testid="genie-message" data-preview={m.preview ? "shown" : undefined}>
      {m.tools.length > 0 && <Trace tools={m.tools} live={!!m.streaming} />}
      {(m.text || m.streaming) && <p className={`max-w-[60ch] text-[1.0625rem] leading-relaxed whitespace-pre-wrap ${m.failed ? "text-chili" : ""} ${m.streaming ? "caret" : ""}`}>{m.text.trim()}</p>}
      {order && <OrderTwig order={order} onCancel={() => onCancel(order.id)} />}
    </div>
  );
}

function Trace({ tools, live }: { tools: ToolTrace[]; live: boolean }) {
  const last = tools.at(-1)!;
  return (
    <details className="group text-sm" data-testid="trace">
      <summary className="w-fit cursor-pointer rounded-md font-medium text-moss">
        {live && last.ok === undefined ? `Running ${last.tool}…` : `${tools.length} ${tools.length === 1 ? "step" : "steps"} taken`}
      </summary>
      <ol className="mt-2 grid gap-2 border-l-2 border-line pl-4">
        {tools.map((t) => (
          <li key={t.id}>
            <div className="flex flex-wrap items-baseline gap-x-3">
              <code className="font-semibold">{t.tool}</code>
              {t.ms !== undefined && <span className="text-moss tabular-nums">{t.ms} ms</span>}
              {t.origin === "harness" && <span className="text-moss">run by the app, not the model</span>}
              {t.error_code && <span className="font-semibold text-chili">{t.error_code}</span>}
            </div>
            {Object.keys(t.args).length > 0 && <code className="block text-xs break-all text-moss">{JSON.stringify(t.args)}</code>}
            {t.summary && <p>{t.summary}</p>}
          </li>
        ))}
      </ol>
    </details>
  );
}

function Ticket({ cart, busy, onQty, onCheckout }: { cart: CartOut | null; busy: boolean; onQty: (id: string, n: number) => void; onCheckout: () => void }) {
  if (!cart?.items.length)
    return (
      <div className="ticket px-6 text-center" data-testid="cart-empty">
        <h2 className="mt-6 text-xl font-bold">Nothing on the ticket</h2>
        <p className="mt-1 mb-6 text-moss">Dishes appear here as Genie adds them.</p>
      </div>
    );
  return (
    <div className="ticket on-paper px-6" data-testid="cart">
      <h2 className="text-xl font-bold">{cart.restaurant?.name}</h2>
      <p className={cart.restaurant?.is_open ? "text-sm text-moss" : "text-sm font-semibold text-chili"}>{cart.restaurant?.is_open ? `About ${cart.eta_minutes} min` : "Closed right now"}</p>
      <ul className="my-4 divide-y divide-dashed divide-line border-y border-dashed border-line">
        {cart.items.map((i) => (
          <li key={i.dish_id} className="stamp py-3">
            <div className="flex items-start gap-2">
              <span className="mt-1"><VegMark type={i.veg_type} /></span>
              <span className="flex-1 font-medium">{i.name}</span>
              <span className="font-semibold tabular-nums">{inr(i.line_total_inr)}</span>
            </div>
            <div className="mt-2 flex items-center gap-1 pl-5">
              <button className="size-8 rounded-full border border-line text-lg leading-none hover:border-ink" disabled={busy} onClick={() => onQty(i.dish_id, i.quantity - 1)} aria-label={i.quantity === 1 ? `Remove ${i.name}` : `One fewer ${i.name}`}>−</button>
              <span className="w-8 text-center font-semibold tabular-nums" aria-label={`Quantity ${i.quantity}`}>{i.quantity}</span>
              <button className="size-8 rounded-full border border-line text-lg leading-none hover:border-ink" disabled={busy || i.quantity >= 20} onClick={() => onQty(i.dish_id, i.quantity + 1)} aria-label={`One more ${i.name}`}>+</button>
            </div>
          </li>
        ))}
      </ul>
      <dl className="grid grid-cols-[1fr_auto] gap-y-1 tabular-nums">
        <dt className="text-moss">Food</dt><dd>{inr(cart.subtotal_inr)}</dd>
        <dt className="text-moss">Delivery</dt><dd>{inr(cart.delivery_fee_inr)}</dd>
        <dt className="mt-1 text-lg font-bold">Total</dt><dd className="mt-1 text-lg font-bold" data-testid="cart-total">{inr(cart.total_inr)}</dd>
      </dl>
      {cart.over_budget && <p className="mt-2 text-sm font-semibold text-chili">{inr(cart.total_inr - (cart.budget_inr ?? 0))} over your {inr(cart.budget_inr ?? 0)} budget</p>}
      <button className="btn-dark mt-4 mb-2 w-full" disabled={busy} onClick={onCheckout}>Review order</button>
    </div>
  );
}

function Composer({ busy, voice, onSend }: { busy: boolean; voice: ReturnType<typeof useVoice>; onSend: (t: string) => void }) {
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !text.trim()) return;
    onSend(text);
    setText("");
    input.current?.focus();
  }
  return (
    <form onSubmit={submit} className="flex items-center gap-2 rounded-full border border-line bg-white p-1.5 pl-5 focus-within:border-leaf">
      <label htmlFor="msg" className="sr-only">Message Genie</label>
      <input id="msg" ref={input} value={voice.interim || text} readOnly={voice.listening} onChange={(e) => setText(e.target.value)} maxLength={1000} autoComplete="off" placeholder={voice.listening ? "Listening…" : "What are you craving?"} className="min-w-0 flex-1 bg-transparent py-2 focus-visible:outline-none" />
      {voice.canListen && (
        <button type="button" onClick={voice.toggle} disabled={busy} aria-pressed={voice.listening} className={`rounded-full px-3 py-2 text-sm font-semibold ${voice.listening ? "bg-chili text-white" : "text-moss hover:bg-field"}`}>{voice.listening ? "Stop" : "Speak"}</button>
      )}
      {voice.canSpeak && (
        <button type="button" onClick={voice.toggleReadAloud} aria-pressed={voice.readAloud} className={`hidden rounded-full px-3 py-2 text-sm font-semibold sm:block ${voice.readAloud ? "bg-field text-ink" : "text-moss hover:bg-field"}`}>{voice.readAloud ? "Reading aloud" : "Read aloud"}</button>
      )}
      <button className="btn-main py-2" disabled={busy || !text.trim()}>Send</button>
    </form>
  );
}

function Orders({ onClose, onAgain }: { onClose: () => void; onAgain: (t: string) => void }) {
  const [list, setList] = useState<OrderOut[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api.orders().then((r) => setList(r.orders), (e: Error) => setError(e.message));
  }, []);
  return (
    <Sheet title="Your orders" onClose={onClose}>
      {error ? <p className="text-chili">{error}</p> : !list ? <p className="text-moss">Loading…</p> : list.length === 0 ? <p className="text-moss">No orders yet. Your first one will show up here.</p> : (
        <ul className="divide-y divide-line">
          {list.map((o) => (
            <li key={o.id} className="py-4">
              <div className="flex justify-between gap-4 font-semibold"><span>{o.restaurant.name}</span><span className="tabular-nums">{inr(o.total_inr)}</span></div>
              <p className="text-sm text-moss">{o.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")}</p>
              <div className="mt-1 flex items-center justify-between gap-4 text-sm">
                <span>{STATUS_LABEL[o.status]}, {new Date(o.placed_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</span>
                <button className="font-semibold underline underline-offset-4" onClick={() => onAgain(`${o.items[0]!.name} from ${o.restaurant.name}`)}>Order again</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}

function ProfileSheet({ profile, onClose, onSaved, onLeave }: { profile: Profile; onClose: () => void; onSaved: (p: Profile) => void; onLeave: () => void }) {
  const [allergens, setAllergens] = useState<string[]>(profile.allergens);
  const [error, setError] = useState("");
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try {
      onSaved((await api.saveProfile({ ...(f.name?.trim() ? { name: f.name } : {}), diet: f.diet, city: f.city, address_text: f.address, budget_inr: Number(f.budget), allergens: [...allergens, ...profile.unmapped_allergens] })).profile);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save.");
    }
  }
  return (
    <Sheet title="Your profile" onClose={onClose}>
      <form onSubmit={save} className="grid gap-4">
        <label><span className="label">Name</span><input className="field" name="name" defaultValue={profile.name ?? ""} maxLength={80} /></label>
        <div className="grid grid-cols-2 gap-3">
          <label><span className="label">Diet</span><select className="field" name="diet" defaultValue={profile.diet}>{Object.entries(DIET_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label><span className="label">City</span><select className="field" name="city" defaultValue={profile.city}>{CITIES.map((c) => <option key={c}>{c}</option>)}</select></label>
        </div>
        <label><span className="label">Delivery address</span><input className="field" name="address" defaultValue={profile.address_text} maxLength={300} autoComplete="street-address" /></label>
        <AllergenPicker value={allergens} onChange={setAllergens} />
        <label><span className="label">Usual budget per order (₹)</span><input className="field" name="budget" type="number" min={50} max={100000} defaultValue={profile.budget_inr} /></label>
        <p className="text-sm text-moss">Allergies and diet always apply. Saying “nuts are fine today” in chat won’t switch them off, only changing them here will.</p>
        <p role="alert" className="text-sm font-medium text-chili empty:hidden">{error}</p>
        <div className="flex justify-between"><button className="btn-dark">Save profile</button><button type="button" className="btn-line" onClick={onLeave}>Log out</button></div>
      </form>
    </Sheet>
  );
}
