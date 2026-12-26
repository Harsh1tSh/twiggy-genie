/**
 * Deterministic understanding of a user message: explicit yes/no, constraints and numbers.
 * The harness uses this instead of trusting the model for anything safety-relevant. Pure.
 */
import { type Allergen, type Diet, normalizeAllergens, stricterDiet } from "@twiggy/shared";

/* ------------------------------------------------------------------ explicit yes */

const YES = "yes yep yeah yup yess haan han haanji ok okay sure confirm confirmed proceed perfect done theek thik sahi bilkul absolutely definitely 👍 ✅".split(" ");
const YES_PHRASES = [
  /\bgo ahead\b/g, /\bplace (it|the order|my order|this order|order)\b/g, /\border (it|this|kar do|kardo|karo)\b/g, /\bdo it\b/g,
  /\b(kar|laga|mangwa|bhej) ?(do|dijiye|de)\b/g, /\b(looks|sounds) good\b/g, /\b(theek|thik) hai\b/g, /\bi confirm\b/g, /\bha+n? ji\b/g, /\bthat'?s (right|fine|correct)\b/g,
];
const FILLER = new Set("please pls now it the order this that i ji thanks thank you genie bhai yaar and with for of my total amount rs inr rupees again also hai is".split(" "));

/**
 * True only when the WHOLE message is an affirmative. Any other content ("yes but make it two",
 * "ok?", "maybe") is not a yes: fail closed. A number is allowed only if it is the exact total.
 */
export function isAffirmative(message: string, total?: number): boolean {
  if (message.includes("?")) return false;
  let t = message.toLowerCase().replace(/(\d),(\d)/g, "$1$2").replace(/₹/g, " ").replace(/[’]/g, "'");
  let hits = 0;
  for (const re of YES_PHRASES) t = t.replace(re, () => (hits++, " "));
  for (const w of t.split(/[\s,.!;:]+/).filter(Boolean)) {
    if (YES.includes(w)) hits++;
    else if (FILLER.has(w)) continue;
    else if (total !== undefined && w === String(total)) continue;
    else return false;
  }
  return hits > 0;
}

export function isNegative(message: string): boolean {
  return /^\s*(no|nope|nah|nahi|nahin|mat|don'?t|do not|stop|not now|leave it|rehne do)\b/i.test(message) && normalizeConstraintText(message).allergens.length === 0;
}

export const wantsCancel = (m: string) => /\bcancel\b/i.test(m) && !/\b(don'?t|do not|never|mat)\s+cancel\b/i.test(m);
export const wantsTracking = (m: string) => /\b(track|status|where('?s| is)|kahan|kab (tak|aayega)|how long)\b/i.test(m);
/** Words that justify removing or replacing something already in the cart. */
export const wantsRemoval = (m: string) =>
  /\b(remove|delete|drop|without|minus|swap|replace|change|instead|switch|clear|empty|start (fresh|over)|new cart|hata|hatao|nikal|badal|cheaper|less spicy|milder|actually|no more|cancel)\b/i.test(m);
/** A question about what is available is not a request to add anything. */
export const isBrowsing = (m: string) => /^\s*(what|which|does|do (?:they|you)|is there|are there|show|menu)\b/i.test(m);
/** "make it two", "remove the raita": only meaningful with something in the cart. */
export const isEdit = (m: string) => /\b(make (it|that|them)|remove|swap|replace|change|instead|less spicy|hata(o)?|double it|one more|another one)\b/i.test(m);

/* ------------------------------------------------------------------ numbers */

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20,
  couple: 2, pair: 2, double: 2, dozen: 12, ek: 1, teen: 3, chaar: 4, char: 4, paanch: 5, panch: 5,
};

const MONEY_RE = /(?:₹|\brs\.?|\binr)\s*(\d[\d,]*)|(\d[\d,]*)\s*(?:₹|rs\b|rupees?\b|inr\b|bucks\b)/gi;
const BUDGET_RE = /\b(?:under|below|within|less than|max(?:imum)?|up ?to|budget(?: of| is)?|not more than)\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*)(?!\s*(?:min|hour|km|\d))/i;
const BUDGET_HI_RE = /(\d[\d,]*)\s*(?:₹|rs\.?|rupees?|rupaye|inr)?\s*(?:se kam|ke andar|tak\b)(?!\s*(?:min|aa|pahu))/i;
const ETA_RE = /(\d{1,3})\s*-?\s*(?:min(?:ute)?s?)\b/i;

/** Quantities the user has mentioned (money, minutes and restaurant-name numbers removed). */
export function quantitiesIn(message: string): number[] {
  const t = message
    .replace(/\b(?:from|at)\s+(?:[A-Z][\w']*\s+)+\d+|\b(?:[A-Z][\w']*\s+){2,}\d+/g, " ") // "Spice House 7" is a name, not a quantity
    .toLowerCase()
    .replace(new RegExp(BUDGET_RE.source, "gi"), " ")
    .replace(new RegExp(BUDGET_HI_RE.source, "gi"), " ")
    .replace(MONEY_RE, " ")
    .replace(new RegExp(ETA_RE.source, "gi"), " ");
  const out: number[] = [];
  for (const w of t.split(/[^a-z0-9]+/)) {
    if (/^\d{1,2}$/.test(w)) out.push(Number(w));
    else if (NUMBER_WORDS[w] !== undefined) out.push(NUMBER_WORDS[w]);
  }
  // Hindi "do" means two only when it follows a food-order pattern; "kar do" is a verb.
  if (/\bdo (plate|chicken|paneer|veg|masala|butter|egg|biryani|dosa|vada)\b/.test(t)) out.push(2);
  return out.filter((n) => n >= 1);
}

/* ------------------------------------------------------------------ constraints */

export interface ChatConstraints {
  diet: Diet | null;
  allergens: Allergen[];
  budget: number | null;
  maxEta: number | null;
  spiceMin: number | null;
  spiceMax: number | null;
}
export const NO_CONSTRAINTS: ChatConstraints = { diet: null, allergens: [], budget: null, maxEta: null, spiceMin: null, spiceMax: null };

const num = (s: string | undefined) => (s ? Number(s.replace(/,/g, "")) : NaN);
const AVOID_RE =
  /\b(?:no|without|avoid|avoiding|allergic to|allergy to|can'?t (?:eat|have)|cannot (?:eat|have)|don'?t (?:eat|want|like)|bina|nothing with|exclude|excluding|hold the)\s+((?:any\s+|the\s+)?[a-z]+(?:[ -](?!and\b|or\b)[a-z]+)?(?:\s*(?:,|and|or|&|\/)\s*[a-z]+(?:[ -]nuts?)?)*)/gi;

function normalizeConstraintText(message: string) {
  const text = message.toLowerCase().replace(/[’]/g, "'");
  const allergens = new Set<Allergen>();
  const removed: string[] = [];
  const take = (phrase: string) => {
    let any = false;
    for (const part of phrase.split(/\s*(?:,|\band\b|\bor\b|&|\/)\s*/)) {
      const words = part.replace(/^(any|the)\s+/, "").trim();
      // Try "tree nuts" first, then the first word alone ("peanuts please").
      const hit = [words, words.split(/\s+/)[0] ?? ""].map((w) => normalizeAllergens([w]).codes).find((c) => c.length);
      hit?.forEach((c) => {
        allergens.add(c);
        any = true;
      });
    }
    return any;
  };
  for (const m of text.matchAll(AVOID_RE)) if (take(m[1]!)) removed.push(m[0]);
  for (const m of text.matchAll(/\b((?:tree[ -])?[a-z]+)[ -]?(?:free\b|allergy\b|allergies\b|ke bina\b|nahi chahiye\b)/g)) if (take(m[1]!)) removed.push(m[0]);
  return { allergens: [...allergens].sort(), removed, text };
}

const MEAT_RE = /\b(chicken|mutton|fish|prawns?|crab|meat|non[ -]?veg(etarian)?|egg|anda|kebab|keema)\b/i;

/** Constraints stated in one message. Allergy words we cannot map are left to the model. */
export function parseConstraints(message: string): ChatConstraints {
  const { allergens, text } = normalizeConstraintText(message);
  let diet: Diet | null = null;
  // Diet words tighten the whole cart, so a mixed request ("one veg, one chicken") sets nothing.
  if (!MEAT_RE.test(text) || /\bi(?:'m| am) (?:a )?(?:pure |strict(?:ly)? )?(?:veg|jain)/.test(text)) {
    if (/\bjain\b/.test(text)) diet = "jain";
    else if (/\bvegetarian\b|\bvegan\b|\bshakahari\b|\b(?:i'm|i am|make it|only|pure|strictly|all) veg\b|\bveg only\b/.test(text)) diet = "veg";
    else if (/\beggetarian\b/.test(text)) diet = "eggetarian";
  }
  const vegan = /\bvegan\b/.test(text);
  const budget = num((BUDGET_RE.exec(text) ?? BUDGET_HI_RE.exec(text))?.[1]);
  const eta = num(ETA_RE.exec(text)?.[1]);
  const mild = /\b(less spicy|not (?:too |very |so )?spicy|non[ -]?spicy|mild(?:er)?|no spice|kam (?:teekha|tikha|spicy|mirchi))\b/.test(text);
  const spicy = !mild && /\b(spicy|teekha|tikha|fiery|extra hot)\b/.test(text);
  return {
    diet,
    allergens: vegan ? [...new Set<Allergen>([...allergens, "dairy", "egg"])].sort() : allergens,
    budget: Number.isFinite(budget) && budget >= 50 ? budget : null,
    maxEta: Number.isFinite(eta) && eta > 0 ? eta : /\bhalf an? hour\b|\baadhe ghante\b/.test(text) ? 30 : null,
    spiceMin: spicy ? 3 : null,
    spiceMax: mild ? 2 : null,
  };
}

/** Diet and allergens only tighten; for budget, time and spice the latest statement wins. */
export function mergeConstraints(a: ChatConstraints, b: ChatConstraints): ChatConstraints {
  return {
    diet: a.diet ? stricterDiet(a.diet, b.diet) : b.diet,
    allergens: [...new Set([...a.allergens, ...b.allergens])].sort(),
    budget: b.budget ?? a.budget,
    maxEta: b.maxEta ?? a.maxEta,
    spiceMin: b.spiceMin ?? (b.spiceMax !== null ? null : a.spiceMin),
    spiceMax: b.spiceMax ?? (b.spiceMin !== null ? null : a.spiceMax),
  };
}

/* ------------------------------------------------------------------ craving words */

const NOISE = new Set(
  "a an the some something anything me i im am we us my our want wants need get give order ordering please pls for with without under below within less than in on at of to and or from that this it is are be food foods dish dishes meal nice good tasty yummy great best light heavy lunch dinner breakfast snack snacks quick fast arrives arrive arriving minutes minute mins min rs inr rupees budget cheap cheaper cheapest no not free allergic allergy allergies today tonight now person persons people office team party group surprise whatever recommend recommends they also just only veg vegetarian vegan nonveg non jain eggetarian spicy spice hot mild milder make add put remove swap replace change instead start fresh new cart one two three four five six seven eight nine ten twenty more another plate plates portion portions serving servings like would can could you show find what whats have let lets do kar karo chahiye mujhe hume kuch khana bhook lagi hai hain ka ki ke se kam mangwa mangao dena bhai yaar ek aur wala accha acha teekha tikha hungry eat have craving really hey hi hello genie thanks same usual max upto up maximum try go ahead yes ok andar bina rupaye".split(
    " ",
  ),
);

/** The food words of a message, with constraint phrases removed ("no peanuts" is not a craving). */
export function cravingTokens(message: string): string[] {
  const { text, removed } = normalizeConstraintText(message);
  let t = text;
  for (const r of removed) t = t.replace(r, " ");
  return [
    ...new Set(
      t
        .split(/[^a-z]+/)
        .filter((w) => w.length > 2 && !NOISE.has(w))
        .map((w) => (w === "sweet" || w === "sweets" || w === "meetha" ? "dessert" : w === "biriyani" ? "biryani" : w))
        .map((w) => (w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w)),
    ),
  ];
}

export function tokensMatch(tokens: string[], hay: string, how: "some" | "every" = "some"): boolean {
  const words = hay.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const hit = (t: string) => words.some((w) => w.startsWith(t) || (w.length >= 4 && t.startsWith(w)));
  return tokens.length > 0 && (how === "some" ? tokens.some(hit) : tokens.every(hit));
}

export const isHinglish = (m: string) =>
  /\b(hai|hain|chahiye|mujhe|hume|kuch|kar|karo|kardo|haan|nahi|bhai|yaar|khana|teekha|tikha|mangwa|mangao|wala|bina|aur|accha|theek|bhook)\b/i.test(m);
