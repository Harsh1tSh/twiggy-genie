/**
 * Dish safety: the single place that decides whether a dish is safe for a user context.
 * Used by search, menu, add_to_cart, preview_order and place_order. Pure; heavily unit-tested.
 *
 * Fail closed: missing allergen data, unmappable user allergens and unclassifiable diet data all
 * make a dish unsafe.
 */
import { type Allergen, DIET_RANK, type Diet, type VegType, normalizeAllergens, stricterDiet } from "@twiggy/shared";

export interface DishFacts {
  name: string;
  vegType: string;
  jainFriendly: boolean;
  /** null/undefined = allergen data missing. [] = none declared. */
  allergens: readonly string[] | null | undefined;
  spiceLevel: number;
  /** Cuisine of the restaurant; Seafood kitchens are unsafe for fish allergies. */
  cuisine?: string;
}

/** The effective constraints: profile tightened by any session constraints. */
export interface SafetyContext {
  diet: Diet;
  allergens: readonly Allergen[];
  /** Allergen words that could not be mapped. Non-empty → every dish is unsafe. */
  unmappedAllergens: readonly string[];
}

export interface BlockReason {
  code: "ALLERGEN" | "UNKNOWN_ALLERGEN_DATA" | "DIET" | "JAIN";
  message: string;
}

export interface DishVerdict {
  safe: boolean;
  reasons: BlockReason[];
  /** Allergens after adding name-keyword inference to the declared list. */
  effectiveAllergens: Allergen[];
  effectiveVegType: VegType;
  warnings: string[];
}

/** Name keywords that imply an allergen even when the data field is empty. They only add. */
export const NAME_ALLERGEN_KEYWORDS: Record<Allergen, RegExp> = {
  peanut: /\b(peanuts?|groundnuts?|satay|kung pao|chikki|moongphali|mungfali)\b/i,
  tree_nut: /\b(cashews?|kaju|almonds?|badam|pistachios?|pista|walnuts?|akhrot|hazelnuts?|praline|marzipan|pesto|korma|shahi)\b/i,
  dairy: /\b(paneer|butter|cheese|cheesy|cream|creamy|malai|ghee|curd|dahi|lassi|raita|kheer|custard|makhani|kulfi|milk|milkshake|rabri|rasmalai|khoya|mawa)\b/i,
  gluten: /\b(paratha|naan|roti|kulcha|bhature|bhatura|puri|poori|pav|bun|bread|noodles?|pasta|cake|brownie|cookies?|biscuits?|samosa|kathi roll|wrap|maida|wheat|seitan|rava|sooji|suji|upma|manchurian)\b/i,
  egg: /\b(eggs?|omelette|omelet|anda|mayo|mayonnaise|brownie|meringue)\b/i,
  shellfish: /\b(prawns?|shrimps?|crabs?|lobsters?|jhinga|squid|calamari|oysters?|mussels?|clams?|scallops?)\b/i,
  fish: /\b(fish|fishes|machli|machhli|tuna|salmon|pomfret|surmai|bangda|mackerel|sardines?|anchov(y|ies)|basa|tilapia|rohu|hilsa)\b/i,
  soy: /\b(soy|soya|tofu|edamame|schezwan|szechuan|hakka|manchurian|kung pao)\b/i,
};

const NONVEG_RE =
  /\b(chicken|mutton|lamb|goat|fish|prawns?|shrimps?|crabs?|lobsters?|keema|meat|beef|pork|bacon|ham|salami|sausage|seafood|rogan josh|tuna|salmon|squid)\b/i;
const EGG_RE = /\b(eggs?|omelette|omelet|anda)\b/i;
/** Jain excludes onion, garlic and root vegetables. */
export const JAIN_DENY_RE =
  /\b(onions?|garlic|potato(es)?|aloo|pyaz|pyaaz|lahsun|lehsun|ginger|adrak|carrots?|beet(root)?s?|radish(es)?|mooli|yam|shallots?|leeks?|mushrooms?)\b/i;

const VEG_RANK: Record<VegType, number> = { veg: 0, egg: 1, nonveg: 2 };

/** Declared veg type tightened by name keywords. Unknown values fail closed to nonveg. */
export function effectiveVegType(name: string, declared: string): VegType {
  let v: VegType = declared === "veg" || declared === "egg" || declared === "nonveg" ? declared : "nonveg";
  if (NONVEG_RE.test(name)) v = "nonveg";
  else if (EGG_RE.test(name) && VEG_RANK[v] < VEG_RANK.egg) v = "egg";
  return v;
}

export function inferAllergensFromName(name: string): Allergen[] {
  return (Object.keys(NAME_ALLERGEN_KEYWORDS) as Allergen[]).filter((a) => NAME_ALLERGEN_KEYWORDS[a].test(name));
}

/** Which veg types a diet allows. */
export function dietAllows(diet: Diet, veg: VegType): boolean {
  switch (diet) {
    case "jain":
    case "veg":
      return veg === "veg";
    case "eggetarian":
      return veg === "veg" || veg === "egg";
    case "nonveg":
      return true;
  }
}

const LABEL: Record<Allergen, string> = {
  gluten: "gluten",
  dairy: "dairy",
  soy: "soy",
  peanut: "peanut",
  tree_nut: "tree nuts",
  egg: "egg",
  shellfish: "shellfish",
  fish: "fish",
};

export function evaluateDish(dish: DishFacts, ctx: SafetyContext): DishVerdict {
  const reasons: BlockReason[] = [];
  const warnings: string[] = [];

  // ---- allergens
  const declaredKnown = Array.isArray(dish.allergens);
  const declared = declaredKnown ? normalizeAllergens(dish.allergens as string[]).codes : [];
  const inferred = inferAllergensFromName(dish.name);
  const effective = [...new Set<Allergen>([...declared, ...inferred])].sort();

  if (ctx.unmappedAllergens.length > 0) {
    reasons.push({
      code: "UNKNOWN_ALLERGEN_DATA",
      message: `Our menu data does not track ${ctx.unmappedAllergens.join(", ")}, so no dish can be confirmed safe.`,
    });
  }
  if (ctx.allergens.length > 0 && !declaredKnown) {
    reasons.push({ code: "UNKNOWN_ALLERGEN_DATA", message: "Allergen information is missing for this dish." });
  }
  for (const a of ctx.allergens) {
    if (effective.includes(a)) {
      const how = declared.includes(a) ? "" : " (inferred from the dish name)";
      reasons.push({ code: "ALLERGEN", message: `Contains ${LABEL[a]}${how}.` });
    } else if (a === "fish" && dish.cuisine === "Seafood") {
      // The dataset never tags fish; a seafood kitchen cannot be vouched for.
      reasons.push({ code: "ALLERGEN", message: "Prepared in a seafood kitchen; fish cannot be ruled out." });
    }
  }

  // ---- diet
  const veg = effectiveVegType(dish.name, dish.vegType);
  if (!dietAllows(ctx.diet, veg)) {
    const what = veg === "egg" ? "contains egg" : "is non-vegetarian";
    reasons.push({ code: "DIET", message: `This dish ${what}, which doesn't fit a ${ctx.diet} diet.` });
  } else if (ctx.diet === "jain") {
    if (!dish.jainFriendly) reasons.push({ code: "JAIN", message: "Not marked Jain-friendly." });
    else if (JAIN_DENY_RE.test(dish.name))
      reasons.push({ code: "JAIN", message: "The name suggests onion, garlic or root vegetables." });
  }

  return { safe: reasons.length === 0, reasons, effectiveAllergens: effective, effectiveVegType: veg, warnings };
}

/** Merge profile with session constraints. Session constraints can only tighten. */
export function effectiveContext(
  profile: { diet: Diet; allergens: readonly Allergen[]; unmappedAllergens: readonly string[] },
  session?: { diet?: Diet | null; allergens?: readonly Allergen[]; unmappedAllergens?: readonly string[] } | null,
): SafetyContext {
  const diet = stricterDiet(profile.diet, session?.diet ?? null);
  const allergens = [...new Set<Allergen>([...profile.allergens, ...(session?.allergens ?? [])])].sort();
  const unmapped = [...new Set([...profile.unmappedAllergens, ...(session?.unmappedAllergens ?? [])])].sort();
  return { diet, allergens, unmappedAllergens: unmapped };
}

export function isStricterOrEqual(candidate: Diet, base: Diet): boolean {
  return DIET_RANK[candidate] <= DIET_RANK[base];
}
