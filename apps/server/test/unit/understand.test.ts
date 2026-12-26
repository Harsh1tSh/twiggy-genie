import { describe, expect, it } from "vitest";
import { cravingTokens, isAffirmative, mergeConstraints, NO_CONSTRAINTS, parseConstraints, quantitiesIn } from "../../src/agent/understand";

describe("isAffirmative (fail closed)", () => {
  it.each(["yes", "Yes, place it", "yep go ahead", "ok", "haan kar do", "haan ji", "confirm", "Yes, confirm ₹2,310", "place the order", "theek hai", "👍"])("yes: %s", (m) =>
    expect(isAffirmative(m, 2310)).toBe(true));
  it.each(["hmm", "maybe", "yes but make it two", "ok?", "yes and add a raita", "no", "not yet", "yes, confirm ₹500", "what's in it", "", "please", "yes if it's under 300", "ok wait", "don't place it", "yesterday"])("not yes: %s", (m) =>
    expect(isAffirmative(m, 2310)).toBe(false));
});

describe("parseConstraints", () => {
  const p = parseConstraints;
  it("reads the first sample intent in full", () =>
    expect(p("order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian")).toEqual({
      diet: "veg", allergens: ["peanut"], budget: 300, maxEta: 30, spiceMin: 3, spiceMax: null,
    }));
  it.each([
    ["no peanuts or dairy", ["dairy", "peanut"]],
    ["gluten free please", ["gluten"]],
    ["gluten-free dosa", ["gluten"]],
    ["I'm allergic to tree nuts", ["tree_nut"]],
    ["I have a soy allergy", ["soy"]],
    ["without egg", ["egg"]],
    ["bina peanut ke", ["peanut"]],
    ["I'm fine with nuts today", []],
    ["the order is free", []],
    ["paneer butter masala", []],
    ["no problem", []],
  ])("%s → %j", (m, a) => expect(p(m).allergens).toEqual(a));
  it("does not read minutes as a budget", () => expect(p("within 30 minutes")).toMatchObject({ budget: null, maxEta: 30 }));
  it("reads Hinglish budgets", () => expect(p("kuch teekha 300 se kam").budget).toBe(300));
  it("does not tighten the diet for mixed or non-veg requests", () => {
    expect(p("one veg biryani and one chicken biryani").diet).toBeNull();
    expect(p("non vegetarian food").diet).toBeNull();
    expect(p("actually make it vegetarian").diet).toBe("veg");
  });
  it("never loosens diet or allergens on merge", () => {
    const a = mergeConstraints(NO_CONSTRAINTS, p("jain food, gluten free"));
    const b = mergeConstraints(a, p("eggetarian is fine"));
    expect(b.diet).toBe("jain");
    expect(b.allergens).toEqual(["gluten"]);
  });
});

describe("numbers and cravings", () => {
  it.each([
    ["chicken biryani for two", [2]],
    ["order 10 paneer biryanis for the office", [10]],
    ["something under 300 in 30 minutes", []],
    ["order from Spice House 7", []],
    ["haan kar do", []],
    ["do plate chole", [2]],
    ["₹500 thali", []],
  ])("%s → %j", (m, q) => expect(quantitiesIn(m)).toEqual(q));
  it("drops constraint phrases from the craving", () => {
    expect(cravingTokens("order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian")).toEqual([]);
    expect(cravingTokens("chinese food, I am allergic to soy")).toEqual(["chinese"]);
    expect(cravingTokens("chicken biryani for two")).toEqual(["chicken", "biryani"]);
    expect(cravingTokens("something nice")).toEqual([]);
  });
});
