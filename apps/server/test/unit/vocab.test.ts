import { normalizeAllergens, normalizeCity, normalizeDiet, stricterDiet } from "@twiggy/shared";
import { describe, expect, it } from "vitest";

describe("allergen alias map", () => {
  it.each([
    ["peanut", ["peanut"]],
    ["Groundnut", ["peanut"]],
    ["  PEANUTS ", ["peanut"]],
    ["cashew", ["tree_nut"]],
    ["almond", ["tree_nut"]],
    ["tree nuts", ["tree_nut"]],
    ["tree_nut", ["tree_nut"]],
    ["nuts", ["peanut", "tree_nut"]],
    ["milk", ["dairy"]],
    ["lactose", ["dairy"]],
    ["wheat", ["gluten"]],
    ["prawn", ["shellfish"]],
    ["crustacean", ["shellfish"]],
    ["seafood", ["fish", "shellfish"]],
    ["eggs", ["egg"]],
    ["soya", ["soy"]],
    ["peanut allergy", ["peanut"]],
  ])("%s → %j", (word, codes) => {
    expect(normalizeAllergens([word]).codes).toEqual(codes);
    expect(normalizeAllergens([word]).unknown).toEqual([]);
  });

  it("splits comma lists and dedupes", () => {
    expect(normalizeAllergens(["peanut, groundnut", "dairy"]).codes).toEqual(["dairy", "peanut"]);
  });

  it("keeps unmappable words as unknown (guardrails fail closed on them)", () => {
    expect(normalizeAllergens(["sesame", "mustard"])).toEqual({ codes: [], unknown: ["mustard", "sesame"] });
  });

  it("ignores none/empty", () => {
    expect(normalizeAllergens(["none", "", "  "])).toEqual({ codes: [], unknown: [] });
    expect(normalizeAllergens(undefined)).toEqual({ codes: [], unknown: [] });
  });
});

describe("diet and city normalization", () => {
  it("parses diets leniently", () => {
    expect(normalizeDiet("VEG")).toBe("veg");
    expect(normalizeDiet(" Vegetarian ")).toBe("veg");
    expect(normalizeDiet("non-veg")).toBe("nonveg");
    expect(normalizeDiet("Eggetarian")).toBe("eggetarian");
    expect(normalizeDiet("jain")).toBe("jain");
    expect(normalizeDiet("keto")).toBeNull();
  });
  it("picks the stricter diet", () => {
    expect(stricterDiet("nonveg", "veg")).toBe("veg");
    expect(stricterDiet("jain", "nonveg")).toBe("jain");
    expect(stricterDiet("veg", null)).toBe("veg");
  });
  it("maps city aliases", () => {
    expect(normalizeCity("bangalore")).toBe("Bengaluru");
    expect(normalizeCity("BOMBAY")).toBe("Mumbai");
    expect(normalizeCity("Atlantis")).toBeNull();
  });
});
