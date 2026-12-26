import type { Suggestions } from "@twiggy/shared";
import { desc, eq } from "drizzle-orm";
import { RULES } from "../config";
import { userDishStats } from "../db/schema";
import type { UserRow } from "./profile";
import { getMenu, searchRestaurants } from "./restaurants";
import type { Services } from "./services";

/** What people order by hour (IST). A simple, stated heuristic: there is no real popularity data. */
export function mealSlot(now: Date): { greeting: string; cuisine: string } {
  const h = new Date(now.getTime() + RULES.TIMEZONE_OFFSET_MIN * 60_000).getUTCHours();
  if (h >= 5 && h < 11) return { greeting: "Good morning. Breakfast?", cuisine: "South Indian" };
  if (h >= 11 && h < 16) return { greeting: "It's lunchtime.", cuisine: "Biryani" };
  if (h >= 16 && h < 19) return { greeting: "Time for a snack?", cuisine: "Street Food" };
  if (h >= 19 && h < 23) return { greeting: "It's dinner time.", cuisine: "North Indian" };
  return { greeting: "Up late? Something sweet might help.", cuisine: "Desserts" };
}

/** Preference memory (G2) and time-of-day picks. Both pass through the same guardrails as search. */
export async function suggestions(s: Services, user: UserRow): Promise<Suggestions> {
  const slot = mealSlot(s.clock.now());
  const stats = await s.db.select().from(userDishStats).where(eq(userDishStats.userId, user.id)).orderBy(desc(userDishStats.orderCount), desc(userDishStats.lastOrderedAt)).limit(5);
  let usual: Suggestions["usual"] = null;
  for (const st of stats) {
    const menu = await getMenu(s, user, { restaurant_id: st.restaurantId }).catch(() => null);
    const dish = menu?.dishes.find((d) => d.id === st.dishId);
    // Offered only if it is still safe for the current profile and the restaurant is open.
    if (menu?.restaurant.is_open && menu.restaurant.city === user.city && dish?.safe_for_you) {
      usual = { restaurant: menu.restaurant.name, dish: dish.name, price_inr: dish.price_inr, prompt: `${dish.name} from ${menu.restaurant.name}` };
      break;
    }
  }
  const max_price = Math.max(1, user.budgetInr - RULES.DELIVERY_FEE_INR);
  let found = await searchRestaurants(s, user, { cuisine: slot.cuisine, max_price, limit: 3 });
  if (!found.restaurants.length) found = await searchRestaurants(s, user, { max_price, limit: 3 });
  return {
    greeting: slot.greeting,
    usual,
    popular: found.restaurants.map((r) => {
      const d = r.top_safe_dishes[0]!;
      return { restaurant: r.name, dish: d.name, price_inr: d.price_inr, eta_minutes: d.eta_minutes, prompt: `${d.name} from ${r.name}` };
    }),
  };
}
