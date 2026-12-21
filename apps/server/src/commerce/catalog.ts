import type { Db } from "../db/client";
import { dishes, restaurants } from "../db/schema";
import { computeCityCentres, type LatLng, median } from "../geo/eta";

export type RestaurantRow = typeof restaurants.$inferSelect;
export type DishRow = typeof dishes.$inferSelect;

interface Snapshot {
  restaurants: RestaurantRow[];
  byId: Map<string, RestaurantRow>;
  dishesByRestaurant: Map<string, DishRow[]>;
  dishById: Map<string, DishRow>;
  medianPrep: Map<string, number>;
  cityCentres: Map<string, LatLng>;
  loadedAt: number;
}

/**
 * Read-through cache of the catalog for search and menu (3,000 dishes fit easily in memory).
 * Cart and order paths never trust it for open status or prices: they re-read from the DB.
 */
export class Catalog {
  private snap: Snapshot | null = null;
  private loading: Promise<Snapshot> | null = null;

  constructor(
    private readonly db: Db,
    private readonly ttlMs: number,
  ) {}

  invalidate() {
    this.snap = null;
  }

  async get(): Promise<Snapshot> {
    if (this.snap && Date.now() - this.snap.loadedAt < this.ttlMs) return this.snap;
    this.loading ??= this.load().finally(() => (this.loading = null));
    this.snap = await this.loading;
    return this.snap;
  }

  private async load(): Promise<Snapshot> {
    const [rs, ds] = await Promise.all([this.db.select().from(restaurants), this.db.select().from(dishes)]);
    rs.sort((a, b) => a.id.localeCompare(b.id));
    const dishesByRestaurant = new Map<string, DishRow[]>();
    for (const d of ds) {
      const list = dishesByRestaurant.get(d.restaurantId) ?? [];
      list.push(d);
      dishesByRestaurant.set(d.restaurantId, list);
    }
    for (const list of dishesByRestaurant.values()) list.sort((a, b) => a.id.localeCompare(b.id));
    const medianPrep = new Map([...dishesByRestaurant].map(([id, l]) => [id, median(l.map((d) => d.prepMinutes))]));
    return {
      restaurants: rs,
      byId: new Map(rs.map((r) => [r.id, r])),
      dishesByRestaurant,
      dishById: new Map(ds.map((d) => [d.id, d])),
      medianPrep,
      cityCentres: computeCityCentres(rs),
      loadedAt: Date.now(),
    };
  }
}
