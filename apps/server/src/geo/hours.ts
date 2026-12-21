import { RULES } from "../config";

/** Minutes since local (IST) midnight. */
function localMinutes(now: Date, offsetMin: number): number {
  const m = Math.floor(now.getTime() / 60000) + offsetMin;
  return ((m % 1440) + 1440) % 1440;
}

function parseHm(s: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mm = Number(m[2]);
  if (h > 24 || mm > 59) return null;
  return (h * 60 + mm) % 1440;
}

/**
 * Is `now` inside "HH:MM-HH:MM"? Windows that wrap past midnight ("18:00-02:00") are supported.
 * Unparseable hours fail closed (not open).
 */
export function withinOpenHours(openHours: string, now: Date, offsetMin: number = RULES.TIMEZONE_OFFSET_MIN): boolean {
  const [a, b] = openHours.split("-");
  if (!a || !b) return false;
  const start = parseHm(a);
  const end = parseHm(b);
  if (start === null || end === null) return false;
  const t = localMinutes(now, offsetMin);
  if (start === end) return true; // 24h
  return start < end ? t >= start && t < end : t >= start || t < end;
}

/** The single open/closed rule (see DECISIONS.md). */
export function isRestaurantOpen(
  r: { isOpen: boolean; openHours: string },
  now: Date,
  enforceHours: boolean,
): boolean {
  if (!r.isOpen) return false;
  return enforceHours ? withinOpenHours(r.openHours, now) : true;
}
