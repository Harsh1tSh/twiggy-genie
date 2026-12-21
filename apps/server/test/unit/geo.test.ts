import { describe, expect, it } from "vitest";
import { etaMinutes, haversineKm, median, travelMinutes } from "../../src/geo/eta";
import { isRestaurantOpen, withinOpenHours } from "../../src/geo/hours";

// IST = UTC+5:30. 10:00 IST = 04:30Z.
const ist = (hhmm: string) => new Date(`2026-12-21T${hhmm}:00+05:30`);

describe("eta", () => {
  it("haversine is sane (Bengaluru MG Road → Koramangala ≈ 4 km)", () => {
    const km = haversineKm({ lat: 12.9756, lng: 77.6066 }, { lat: 12.9352, lng: 77.6245 });
    expect(km).toBeGreaterThan(4);
    expect(km).toBeLessThan(5.5);
  });
  it("travel = ceil(km/25*60) + 5", () => {
    expect(travelMinutes(0)).toBe(5);
    expect(travelMinutes(5)).toBe(17);
    expect(travelMinutes(5.01)).toBe(18);
  });
  it("eta = prep + travel", () => {
    expect(etaMinutes(10, 5)).toBe(27);
  });
  it("median", () => {
    expect(median([30, 10, 20])).toBe(20);
    expect(median([10, 20])).toBe(15);
    expect(median([])).toBe(0);
  });
});

describe("open hours", () => {
  it("normal window", () => {
    expect(withinOpenHours("10:00-23:00", ist("09:59"))).toBe(false);
    expect(withinOpenHours("10:00-23:00", ist("10:00"))).toBe(true);
    expect(withinOpenHours("10:00-23:00", ist("22:59"))).toBe(true);
    expect(withinOpenHours("10:00-23:00", ist("23:00"))).toBe(false);
  });
  it("window wrapping past midnight", () => {
    expect(withinOpenHours("18:00-02:00", ist("17:59"))).toBe(false);
    expect(withinOpenHours("18:00-02:00", ist("23:30"))).toBe(true);
    expect(withinOpenHours("18:00-02:00", ist("01:59"))).toBe(true);
    expect(withinOpenHours("18:00-02:00", ist("02:00"))).toBe(false);
  });
  it("garbage hours fail closed", () => {
    expect(withinOpenHours("always", ist("12:00"))).toBe(false);
  });
  it("is_open=false always wins; hours apply only when enforced", () => {
    expect(isRestaurantOpen({ isOpen: false, openHours: "10:00-23:00" }, ist("12:00"), false)).toBe(false);
    expect(isRestaurantOpen({ isOpen: true, openHours: "10:00-23:00" }, ist("03:00"), false)).toBe(true);
    expect(isRestaurantOpen({ isOpen: true, openHours: "10:00-23:00" }, ist("03:00"), true)).toBe(false);
  });
});
