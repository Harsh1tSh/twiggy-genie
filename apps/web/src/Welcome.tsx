import { CITIES, type Profile } from "@twiggy/shared";
import { type FormEvent, useState } from "react";
import { api } from "./api";
import { AllergenPicker, DIET_LABEL, Mark } from "./bits";

const PEOPLE = [
  { who: "Vegetarian, no peanuts", city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 500 },
  { who: "Jain", city: "Mumbai", diet: "jain", allergens: [], budget: 500 },
  { who: "Non-veg, no shellfish", city: "Hyderabad", diet: "nonveg", allergens: ["shellfish"], budget: 800 },
];

export function Welcome({ onEnter }: { onEnter: (a: { token: string; profile: Profile }) => void }) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [allergens, setAllergens] = useState<string[]>([]);

  async function go(key: string, f: () => Promise<{ token: string; profile: Profile }>) {
    setBusy(key);
    setError("");
    try {
      onEnter(await f());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
      setBusy("");
    }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    void go("form", () =>
      mode === "login" ? api.login(f.email!, f.password!) : api.signup({ email: f.email, password: f.password, name: f.name || undefined, diet: f.diet, city: f.city, budget: Number(f.budget) || undefined, allergens }),
    );
  }

  return (
    <main className="grid min-h-full lg:grid-cols-[1.25fr_1fr]">
      <section className="flex flex-col justify-between gap-12 bg-ink px-6 py-8 text-paper sm:px-12 lg:px-16 lg:py-12">
        <Mark />
        <div className="max-w-xl">
          <h1 className="text-5xl leading-[0.98] font-bold sm:text-7xl">Say what you crave. Skip what you can’t eat.</h1>
          <p className="mt-6 max-w-md text-lg text-field">Genie orders food by chat. It checks every dish against your diet and allergies, and nothing is ordered until you say yes.</p>
        </div>
        <div>
          <h2 className="text-xl font-semibold">Try it now as someone who is…</h2>
          <ul className="mt-4 grid gap-2 sm:grid-cols-3">
            {PEOPLE.map((p, i) => (
              <li key={p.who}>
                <button
                  data-testid={`demo-${i}`}
                  disabled={!!busy}
                  onClick={() => void go(p.who, () => api.demo(p))}
                  className={`h-full w-full rounded-2xl p-4 text-left transition-colors ${i === 0 ? "bg-haldi text-ink hover:bg-[#ffc44d]" : "border border-paper/30 hover:border-paper"}`}
                >
                  <span className="block font-semibold">{busy === p.who ? "Setting the table…" : p.who}</span>
                  <span className={`text-sm ${i === 0 ? "text-ink/80" : "text-field"}`}>in {p.city}</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-sm text-field">No sign-up. Demo kitchens, demo money.</p>
        </div>
      </section>

      <section className="on-field flex flex-col justify-center px-6 py-10 sm:px-12">
        <form onSubmit={submit} className="mx-auto w-full max-w-sm">
          <h2 className="text-3xl font-bold">{mode === "login" ? "Log in" : "Create an account"}</h2>
          <div className="mt-6 grid gap-4">
            {mode === "signup" && (
              <label><span className="label">Name</span><input className="field" name="name" autoComplete="name" maxLength={80} /></label>
            )}
            <label><span className="label">Email</span><input className="field" name="email" type="email" required autoComplete="email" /></label>
            <label>
              <span className="label">Password{mode === "signup" && " (8 characters or more)"}</span>
              <input className="field" name="password" type="password" required minLength={mode === "signup" ? 8 : 1} autoComplete={mode === "login" ? "current-password" : "new-password"} />
            </label>
            {mode === "signup" && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <label><span className="label">Diet</span><select className="field" name="diet" defaultValue="veg">{Object.entries(DIET_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
                  <label><span className="label">City</span><select className="field" name="city">{CITIES.map((c) => <option key={c}>{c}</option>)}</select></label>
                </div>
                <AllergenPicker value={allergens} onChange={setAllergens} />
                <label><span className="label">Usual budget per order (₹)</span><input className="field" name="budget" type="number" min={50} max={100000} defaultValue={500} /></label>
              </>
            )}
            <button className="btn-dark" disabled={!!busy}>{busy === "form" ? "One moment…" : mode === "login" ? "Log in" : "Create account"}</button>
          </div>
          <p role="alert" className="mt-3 min-h-6 text-sm font-medium text-chili">{error}</p>
          <button type="button" className="font-semibold underline underline-offset-4" onClick={() => { setMode(mode === "login" ? "signup" : "login"); setError(""); }}>
            {mode === "login" ? "New here? Create an account" : "Have an account? Log in"}
          </button>
        </form>
      </section>
    </main>
  );
}
