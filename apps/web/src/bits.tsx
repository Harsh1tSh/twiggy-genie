import { type Diet, DATASET_ALLERGENS, type OrderOut, type OrderStatus } from "@twiggy/shared";
import { type ReactNode, useEffect, useRef } from "react";

export const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;
export const DIET_LABEL: Record<Diet, string> = { jain: "Jain", veg: "Vegetarian", eggetarian: "Eggetarian", nonveg: "Non-veg" };
export const ALLERGEN_LABEL: Record<string, string> = { gluten: "Gluten", dairy: "Dairy", soy: "Soy", peanut: "Peanut", tree_nut: "Tree nuts", egg: "Egg", shellfish: "Shellfish", fish: "Fish" };
export const STATUS_LABEL: Record<OrderStatus, string> = { PLACED: "Order placed", ACCEPTED: "Restaurant accepted", PREPARING: "Cooking", OUT_FOR_DELIVERY: "Out for delivery", DELIVERED: "Delivered", CANCELLED: "Cancelled" };

export function Mark() {
  return (
    <span className="flex items-center gap-2.5 font-display text-2xl font-bold tracking-tight">
      <svg viewBox="0 0 32 32" className="size-8" aria-hidden="true">
        <path d="M6 28C14 23 19 16 22 5" stroke="var(--color-haldi)" strokeWidth="2.6" fill="none" strokeLinecap="round" />
        <path d="M14 21C8 21 5 17 5 12c6 0 9 4 9 9ZM17.500 16.500c6 1 9.500-1 10-6-5.500-.5-9 1-10 6Z" fill="var(--color-sprout)" />
      </svg>
      Twiggy
    </span>
  );
}

/** The Indian veg / egg / non-veg packaging mark, with a text label for screen readers. */
export function VegMark({ type }: { type: string }) {
  const color = type === "veg" ? "#2f7d4a" : type === "egg" ? "#a86a00" : "#b3261e";
  const label = type === "veg" ? "Vegetarian" : type === "egg" ? "Contains egg" : "Non-vegetarian";
  return (
    <svg viewBox="0 0 14 14" className="size-3.5 shrink-0" role="img" aria-label={label}>
      <rect x="1" y="1" width="12" height="12" rx="2" fill="none" stroke={color} strokeWidth="1.6" />
      {type === "nonveg" ? <path d="M7 3.800 10.200 9.800H3.800Z" fill={color} /> : <circle cx="7" cy="7" r="3" fill={color} />}
    </svg>
  );
}

export function AllergenPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const all = [...DATASET_ALLERGENS, "fish"];
  return (
    <fieldset>
      <legend className="label">Allergies</legend>
      <div className="flex flex-wrap gap-2">
        {all.map((a) => (
          <label key={a} className="cursor-pointer rounded-full border border-line bg-white px-3 py-1.5 text-sm has-checked:border-chili has-checked:bg-chili has-checked:text-white has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-leaf">
            <input type="checkbox" className="sr-only" checked={value.includes(a)} onChange={(e) => onChange(e.target.checked ? [...value, a] : value.filter((x) => x !== a))} />
            {ALLERGEN_LABEL[a]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()} aria-label={title} className="on-paper m-auto max-h-[88dvh] w-[min(34rem,calc(100vw-2rem))] rounded-3xl bg-paper p-0 text-ink backdrop:bg-ink/50">
      <div className="p-6 sm:p-8">
        <div className="mb-5 flex items-center justify-between gap-4">
          <h2 className="text-2xl font-bold">{title}</h2>
          <button className="rounded-full px-3 py-1.5 font-semibold hover:bg-field" onClick={() => ref.current?.close()}>Close</button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

const FLOW: OrderStatus[] = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });

/** Order tracking as a twig: one leaf opens at each stage. */
export function OrderTwig({ order, onCancel }: { order: OrderOut; onCancel?: () => void }) {
  const cancelled = order.status === "CANCELLED";
  const reached = cancelled ? order.timeline.filter((t) => t.reached && t.status !== "CANCELLED").length : FLOW.indexOf(order.status) + 1;
  return (
    <article data-testid="order-card" data-status={order.status} className="rise rounded-3xl bg-ink p-5 text-paper">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-xl font-semibold">{STATUS_LABEL[order.status]}</h3>
          <p className="text-sm text-field">{order.restaurant.name}, {inr(order.total_inr)}</p>
        </div>
        {order.cancellable && onCancel && <button className="rounded-full border border-paper/40 px-3 py-1.5 text-sm font-semibold hover:border-paper" onClick={onCancel}>Cancel order</button>}
      </div>
      <svg viewBox="0 0 400 74" className="mt-3 w-full overflow-visible" aria-hidden="true">
        <path d="M10 52C90 44 150 58 220 48S340 40 390 30" fill="none" stroke="#3c6a4e" strokeWidth="4" strokeLinecap="round" />
        <path d="M10 52C90 44 150 58 220 48S340 40 390 30" fill="none" stroke={cancelled ? "var(--color-moss)" : "var(--color-haldi)"} strokeWidth="4" strokeLinecap="round" pathLength={100} strokeDasharray={100} strokeDashoffset={100 - Math.max(3, ((reached - 1) / 4) * 100)} style={{ transition: "stroke-dashoffset 1s var(--ease-out-soft)" }} />
        {[[14, 51], [104, 49], [200, 50], [294, 42], [382, 31]].map(([x, y], i) => (
          <g key={i} transform={`translate(${x} ${y})`}>
            <path className="leaf" d={i % 2 ? "M0 0C-3-16 6-26 20-28 21-13 13-3 0 0Z" : "M0 0C-15-4-20-15-18-29-4-26 3-15 0 0Z"} style={{ transformOrigin: i % 2 ? "0% 100%" : "100% 100%", transform: i < reached ? "scale(1)" : "scale(0.3)" }} fill={i < reached ? (cancelled ? "var(--color-moss)" : "var(--color-sprout)") : "#3c6a4e"} />
          </g>
        ))}
      </svg>
      <ol className="mt-2 grid grid-cols-5 gap-1 text-center text-xs text-field">
        {FLOW.map((s, i) => {
          const t = order.timeline.find((x) => x.status === s);
          return (
            <li key={s} aria-current={s === order.status ? "step" : undefined} className={i < reached ? "text-paper" : ""}>
              <span className="block font-medium">{["Placed", "Accepted", "Cooking", "On the way", "Delivered"][i]}</span>
              {t?.reached && <time dateTime={t.at}>{clock(t.at)}</time>}
            </li>
          );
        })}
      </ol>
      {cancelled && <p className="mt-3 text-sm text-field">{order.cancel_reason ?? "Cancelled"}. You won’t be charged.</p>}
    </article>
  );
}
