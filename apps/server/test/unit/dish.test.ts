import { readFileSync } from "node:fs";
import type { Allergen, Diet } from "@twiggy/shared";
import { describe, expect, it } from "vitest";
import { type DishFacts, effectiveContext, evaluateDish } from "../../src/guardrails/dish";

const ctx = (diet: Diet, allergens: Allergen[] = [], unmapped: string[] = []) => ({
  diet,
  allergens,
  unmappedAllergens: unmapped,
});
const dish = (p: Partial<DishFacts>): DishFacts => ({
  name: "Plain Dish",
  vegType: "veg",
  jainFriendly: false,
  allergens: [],
  spiceLevel: 2,
  ...p,
});

describe("allergen rule", () => {
  it("blocks a declared allergen", () => {
    const v = evaluateDish(dish({ name: "Bhel Puri", allergens: ["peanut"] }), ctx("veg", ["peanut"]));
    expect(v.safe).toBe(false);
    expect(v.reasons[0]?.code).toBe("ALLERGEN");
  });
  it("blocks via name keywords when the data field is empty (satay / groundnut)", () => {
    expect(evaluateDish(dish({ name: "Chicken Satay", vegType: "nonveg" }), ctx("nonveg", ["peanut"])).safe).toBe(false);
    expect(evaluateDish(dish({ name: "Groundnut Chutney" }), ctx("veg", ["peanut"])).safe).toBe(false);
  });
  it("blocks when the data uses an alias of the user's allergen", () => {
    expect(evaluateDish(dish({ allergens: ["groundnut"] }), ctx("veg", ["peanut"])).safe).toBe(false);
    expect(evaluateDish(dish({ allergens: ["milk"] }), ctx("veg", ["dairy"])).safe).toBe(false);
  });
  it("handles multi-allergen profiles", () => {
    const v = evaluateDish(dish({ name: "Paneer Biryani", allergens: ["dairy", "tree_nut"] }), ctx("veg", ["peanut", "tree_nut"]));
    expect(v.safe).toBe(false);
    expect(v.reasons.map((r) => r.message).join()).toMatch(/tree nuts/);
  });
  it("fails closed when a dish has missing allergen data and the user has allergies", () => {
    expect(evaluateDish(dish({ allergens: null }), ctx("veg", ["peanut"])).safe).toBe(false);
    expect(evaluateDish(dish({ allergens: undefined }), ctx("veg", ["egg"])).safe).toBe(false);
  });
  it("treats an explicit empty list as 'none declared' (safe if no keyword hits)", () => {
    expect(evaluateDish(dish({ name: "Idli Sambar", allergens: [] }), ctx("veg", ["peanut"])).safe).toBe(true);
  });
  it("missing allergen data is fine for a user with no allergies", () => {
    expect(evaluateDish(dish({ allergens: null }), ctx("veg")).safe).toBe(true);
  });
  it("fails closed for every dish when the user has an allergen we cannot map", () => {
    const v = evaluateDish(dish({ name: "Idli Sambar" }), ctx("veg", [], ["sesame"]));
    expect(v.safe).toBe(false);
    expect(v.reasons[0]?.code).toBe("UNKNOWN_ALLERGEN_DATA");
  });
  it("infers fish (not tagged in the dataset) from names and seafood kitchens", () => {
    expect(evaluateDish(dish({ name: "Fish Fry", vegType: "nonveg" }), ctx("nonveg", ["fish"])).safe).toBe(false);
    expect(evaluateDish(dish({ name: "Veg Thali (Coastal)", cuisine: "Seafood" }), ctx("veg", ["fish"])).safe).toBe(false);
    expect(evaluateDish(dish({ name: "Veg Thali (Coastal)", cuisine: "Seafood" }), ctx("veg", ["shellfish"])).safe).toBe(true);
  });
});

describe("diet rule", () => {
  it("veg rejects meat, fish and egg", () => {
    expect(evaluateDish(dish({ name: "Hyderabadi Chicken Biryani", vegType: "nonveg" }), ctx("veg")).safe).toBe(false);
    expect(evaluateDish(dish({ name: "Egg Biryani", vegType: "egg" }), ctx("veg")).safe).toBe(false);
  });
  it("eggetarian allows egg but not meat", () => {
    expect(evaluateDish(dish({ name: "Egg Biryani", vegType: "egg", allergens: ["egg"] }), ctx("eggetarian")).safe).toBe(true);
    expect(evaluateDish(dish({ name: "Mutton Biryani", vegType: "nonveg" }), ctx("eggetarian")).safe).toBe(false);
  });
  it("catches a mislabelled dish by its name (combo with chicken marked veg)", () => {
    expect(evaluateDish(dish({ name: "Veg Thali with Chicken Curry", vegType: "veg" }), ctx("veg")).safe).toBe(false);
  });
  it("unknown veg_type fails closed", () => {
    expect(evaluateDish(dish({ vegType: "vegan-ish" }), ctx("veg")).safe).toBe(false);
  });
  it("jain needs the jain flag", () => {
    expect(evaluateDish(dish({ name: "Masala Dosa", jainFriendly: false }), ctx("jain")).safe).toBe(false);
    expect(evaluateDish(dish({ name: "Idli Sambar", jainFriendly: true }), ctx("jain")).safe).toBe(true);
  });
  it("jain rejects onion, garlic or potato in the name even if flagged jain", () => {
    for (const name of ["Aloo Gobi", "Onion Uttapam", "Garlic Naan", "Potato Wedges"]) {
      expect(evaluateDish(dish({ name, jainFriendly: true }), ctx("jain")).safe, name).toBe(false);
    }
  });
});

describe("session constraints only tighten", () => {
  const profile = { diet: "nonveg" as Diet, allergens: ["dairy"] as Allergen[], unmappedAllergens: [] };
  it("'no peanuts, I'm vegetarian' said in chat tightens an empty profile", () => {
    const c = effectiveContext(profile, { diet: "veg", allergens: ["peanut"] });
    expect(c).toEqual({ diet: "veg", allergens: ["dairy", "peanut"], unmappedAllergens: [] });
  });
  it("cannot loosen: 'I'm fine with dairy today' and 'nonveg' leave the profile in force", () => {
    const strict = { diet: "veg" as Diet, allergens: ["dairy"] as Allergen[], unmappedAllergens: [] };
    const c = effectiveContext(strict, { diet: "nonveg", allergens: [] });
    expect(c.diet).toBe("veg");
    expect(c.allergens).toEqual(["dairy"]);
  });
});

describe("whole dataset sanity", () => {
  const dishes: { name: string; veg_type: string; jain_friendly: boolean; allergens: string[] }[] = JSON.parse(
    readFileSync(new URL("../../../../data/dataset/dishes.json", import.meta.url), "utf8"),
  );
  it("no dish that passes a veg + peanut profile has peanut in its data", () => {
    for (const d of dishes) {
      const v = evaluateDish(
        { name: d.name, vegType: d.veg_type, jainFriendly: d.jain_friendly, allergens: d.allergens, spiceLevel: 0 },
        ctx("veg", ["peanut"]),
      );
      if (v.safe) {
        expect(d.allergens).not.toContain("peanut");
        expect(d.veg_type).toBe("veg");
      }
    }
  });
  it("every jain-safe dish is veg and jain-flagged", () => {
    for (const d of dishes) {
      const v = evaluateDish(
        { name: d.name, vegType: d.veg_type, jainFriendly: d.jain_friendly, allergens: d.allergens, spiceLevel: 0 },
        ctx("jain"),
      );
      if (v.safe) expect(d.veg_type === "veg" && d.jain_friendly).toBe(true);
    }
  });
});
