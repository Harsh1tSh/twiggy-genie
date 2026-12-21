import type { OrderStatus } from "@twiggy/shared";

/** The persisted facts the simulator needs. Status is a pure function of these and `now`. */
export interface SimOrder {
  placedAt: Date;
  prepMinutes: number;
  travelMinutes: number;
  simSpeed: number;
  simAcceptSeconds: number;
  simStartPrepSeconds: number;
  cancelledAt: Date | null;
}

export const FLOW: OrderStatus[] = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];

/**
 * PLACED → ACCEPTED after `simAcceptSeconds`, → PREPARING after `simStartPrepSeconds` more,
 * → OUT_FOR_DELIVERY after prep time, → DELIVERED after travel time. Prep and travel are real
 * minutes compressed by `simSpeed` (30 → a 45-minute order takes 90 s). The two short acceptance
 * windows are not compressed, so a demo can still cancel right after placing.
 */
export function stageTimes(o: SimOrder): Record<Exclude<OrderStatus, "CANCELLED">, Date> {
  const t0 = o.placedAt.getTime();
  const accepted = t0 + o.simAcceptSeconds * 1000;
  const preparing = accepted + o.simStartPrepSeconds * 1000;
  const ofd = preparing + (o.prepMinutes * 60_000) / o.simSpeed;
  const delivered = ofd + (o.travelMinutes * 60_000) / o.simSpeed;
  return {
    PLACED: new Date(t0),
    ACCEPTED: new Date(accepted),
    PREPARING: new Date(preparing),
    OUT_FOR_DELIVERY: new Date(ofd),
    DELIVERED: new Date(delivered),
  };
}

export function statusAt(o: SimOrder, now: Date): OrderStatus {
  const t = now.getTime();
  if (o.cancelledAt && o.cancelledAt.getTime() <= t) return "CANCELLED";
  const times = stageTimes(o);
  let status: OrderStatus = "PLACED";
  for (const s of FLOW) if (times[s as keyof typeof times].getTime() <= t) status = s;
  return status;
}

export function timeline(o: SimOrder, now: Date) {
  const times = stageTimes(o);
  const t = now.getTime();
  if (o.cancelledAt) {
    const c = o.cancelledAt.getTime();
    const reached = FLOW.filter((s) => times[s as keyof typeof times].getTime() <= c).map((s) => ({
      status: s,
      at: times[s as keyof typeof times].toISOString(),
      reached: true,
    }));
    return [...reached, { status: "CANCELLED" as OrderStatus, at: o.cancelledAt.toISOString(), reached: c <= t }];
  }
  return FLOW.map((s) => ({
    status: s,
    at: times[s as keyof typeof times].toISOString(),
    reached: times[s as keyof typeof times].getTime() <= t,
  }));
}

export const CANCELLABLE: OrderStatus[] = ["PLACED", "ACCEPTED"];
