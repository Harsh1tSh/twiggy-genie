/**
 * Diet and allergen vocabulary, derived from the twiggy_genie_v1 dataset (see docs/DATA_NOTES.md).
 * The dataset tags 7 allergens; `fish` is added because the data cannot express it (Fish Fry has
 * no allergens), so the guardrails infer it from dish names.
 */

export const ALLERGENS = [
  "gluten",
  "dairy",
  "soy",
  "peanut",
  "tree_nut",
  "egg",
  "shellfish",
  "fish",
] as const;
export type Allergen = (typeof ALLERGENS)[number];

/** Allergens the dataset itself tags on dishes. `fish` is inferred, never declared. */
export const DATASET_ALLERGENS: readonly Allergen[] = [
  "gluten",
  "dairy",
  "soy",
  "peanut",
  "tree_nut",
  "egg",
  "shellfish",
];

export const DIETS = ["jain", "veg", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

/** Strictness: lower is stricter. jain ⊂ veg ⊂ eggetarian ⊂ nonveg. */
export const DIET_RANK: Record<Diet, number> = { jain: 0, veg: 1, eggetarian: 2, nonveg: 3 };

export const VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export type VegType = (typeof VEG_TYPES)[number];

export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;
export type City = (typeof CITIES)[number];

/** Returns the stricter of two diets. */
export function stricterDiet(a: Diet, b: Diet | undefined | null): Diet {
  if (!b) return a;
  return DIET_RANK[b] < DIET_RANK[a] ? b : a;
}

const norm = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[_\-]+/g, " ")
    .replace(/[^a-z ]+/g, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Alias map: user words → allergen codes. One word can map to several codes when the word is
 * ambiguous ("nuts" covers tree nuts AND peanuts, "seafood" covers fish AND shellfish): fail closed.
 */
const ALLERGEN_ALIASES: Record<string, Allergen[]> = {};
function alias(codes: Allergen[], words: string[]) {
  for (const w of words) ALLERGEN_ALIASES[norm(w)] = codes;
}
alias(["gluten"], ["gluten", "wheat", "maida", "atta", "barley", "rye", "semolina", "rava", "sooji", "suji", "celiac", "coeliac"]);
alias(["dairy"], ["dairy", "milk", "lactose", "lactose intolerant", "cheese", "paneer", "butter", "ghee", "cream", "curd", "yogurt", "yoghurt", "dahi", "khoya", "casein", "whey", "doodh"]);
alias(["soy"], ["soy", "soya", "soybean", "soybeans", "soy sauce", "tofu", "edamame"]);
alias(["peanut"], ["peanut", "peanuts", "groundnut", "groundnuts", "moongphali", "mungfali", "moongfali", "monkey nut", "monkey nuts", "arachis"]);
alias(["tree_nut"], ["tree nut", "tree nuts", "treenut", "treenuts", "cashew", "cashews", "kaju", "almond", "almonds", "badam", "pistachio", "pistachios", "pista", "walnut", "walnuts", "akhrot", "hazelnut", "hazelnuts", "pecan", "pecans", "macadamia", "brazil nut", "brazil nuts"]);
alias(["tree_nut", "peanut"], ["nut", "nuts", "all nuts", "any nuts"]);
alias(["egg"], ["egg", "eggs", "anda", "ande"]);
alias(["shellfish"], ["shellfish", "shell fish", "crustacean", "crustaceans", "prawn", "prawns", "shrimp", "shrimps", "crab", "crabs", "lobster", "lobsters", "mollusc", "molluscs", "mollusk", "mollusks", "squid", "oyster", "oysters", "mussel", "mussels", "clam", "clams", "jhinga"]);
alias(["fish"], ["fish", "machli", "machhli", "macchi"]);
alias(["fish", "shellfish"], ["seafood", "sea food"]);

export interface NormalizedAllergens {
  /** Allergen codes we can enforce. */
  codes: Allergen[];
  /** Words we could not map. The guardrails treat every dish as unsafe while any remain. */
  unknown: string[];
}

/** Normalizes free-form allergen words (case-insensitive, trimmed, aliases accepted). */
export function normalizeAllergens(input: readonly string[] | null | undefined): NormalizedAllergens {
  const codes = new Set<Allergen>();
  const unknown = new Set<string>();
  for (const raw of input ?? []) {
    if (typeof raw !== "string") continue;
    // Allow "peanut, dairy" in one string as well as arrays.
    for (const part of raw.split(/[,;/]|\band\b/)) {
      const key = norm(part);
      if (!key || key === "none" || key === "no" || key === "nil") continue;
      const hit = ALLERGEN_ALIASES[key] ?? ALLERGEN_ALIASES[key.replace(/ allergy$| allergic$/, "")];
      if (hit) hit.forEach((c) => codes.add(c));
      else unknown.add(key);
    }
  }
  return { codes: [...codes].sort(), unknown: [...unknown].sort() };
}

export function isAllergen(x: string): x is Allergen {
  return (ALLERGENS as readonly string[]).includes(x);
}

/** Lenient diet parsing: case-insensitive, common synonyms. Returns null if unknown. */
export function normalizeDiet(input: string | null | undefined): Diet | null {
  if (!input) return null;
  const k = norm(input).replace(/ /g, "");
  const map: Record<string, Diet> = {
    jain: "jain",
    veg: "veg",
    vegetarian: "veg",
    vegeterian: "veg",
    pureveg: "veg",
    shakahari: "veg",
    eggetarian: "eggetarian",
    eggitarian: "eggetarian",
    ovovegetarian: "eggetarian",
    egg: "eggetarian",
    nonveg: "nonveg",
    nonvegetarian: "nonveg",
    omnivore: "nonveg",
    any: "nonveg",
    none: "nonveg",
  };
  return map[k] ?? null;
}

/** Case-insensitive city match. Returns null when the city is not served. */
export function normalizeCity(input: string | null | undefined): City | null {
  if (!input) return null;
  const k = norm(input).replace(/ /g, "");
  const map: Record<string, City> = {
    bengaluru: "Bengaluru",
    bangalore: "Bengaluru",
    blr: "Bengaluru",
    mumbai: "Mumbai",
    bombay: "Mumbai",
    delhi: "Delhi",
    newdelhi: "Delhi",
    ncr: "Delhi",
    hyderabad: "Hyderabad",
    hyd: "Hyderabad",
    chennai: "Chennai",
    madras: "Chennai",
    pune: "Pune",
    poona: "Pune",
  };
  return map[k] ?? null;
}
