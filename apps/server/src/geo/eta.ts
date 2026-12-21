import { RULES } from "../config";

export interface LatLng {
  lat: number;
  lng: number;
}

export function haversineKm(a: LatLng, b: LatLng): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** travel = ceil(km / speed * 60) + handover buffer. */
export function travelMinutes(km: number): number {
  return Math.ceil((km / RULES.AVG_SPEED_KMPH) * 60) + RULES.HANDOVER_BUFFER_MIN;
}

/** ETA = prep + travel. For a cart, prep is the slowest item (dishes cook in parallel). */
export function etaMinutes(prepMinutes: number, km: number): number {
  return prepMinutes + travelMinutes(km);
}

export function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

/** City centre = mean of that city's restaurant coordinates (used when a user has no coordinates). */
export function computeCityCentres(rows: { city: string; lat: number; lng: number }[]): Map<string, LatLng> {
  const acc = new Map<string, { lat: number; lng: number; n: number }>();
  for (const r of rows) {
    const a = acc.get(r.city) ?? { lat: 0, lng: 0, n: 0 };
    a.lat += r.lat;
    a.lng += r.lng;
    a.n += 1;
    acc.set(r.city, a);
  }
  return new Map([...acc].map(([c, a]) => [c, { lat: a.lat / a.n, lng: a.lng / a.n }]));
}
