import "server-only";

import { isLowStock } from "@/lib/materials/stock";
import type { ReadContext } from "@/server/capabilities/types";
import { qtyText } from "@/server/capabilities/revenue-card-previews";
import {
  loadItems,
  loadOnHand,
  loadStores,
  type ItemView,
  type OnHandRow,
  type StoreView,
} from "@/server/materials/stock";

/**
 * `stock.low` (slice 7.6): items at or below their reorder level in each store, as the Stores
 * page and the daily low-stock digest judge it (`isLowStock`: an active item with a level above 0,
 * in an active store, that has moved there). Read as the signed-in person: RLS gives a store
 * keeper or line manager only the stores they may see. Quantities only, never values.
 */

export const LOW_STOCK_ROWS = 40;

export interface StockLowDeps {
  stores?: (ctx: ReadContext) => Promise<StoreView[]>;
  items?: (ctx: ReadContext) => Promise<ItemView[]>;
  onHand?: (ctx: ReadContext) => Promise<OnHandRow[]>;
}

export async function stockLowRead(ctx: ReadContext, deps: StockLowDeps = {}) {
  const [stores, items, onHand] = await Promise.all([
    (deps.stores ?? ((c) => loadStores(c.supabase, c.organisationId)))(ctx),
    (deps.items ?? ((c) => loadItems(c.supabase, c.organisationId)))(ctx),
    (deps.onHand ?? ((c) => loadOnHand(c.supabase, c.organisationId)))(ctx),
  ]);
  const storeById = new Map(stores.map((s) => [s.id, s]));
  const itemById = new Map(items.map((i) => [i.id, i]));
  const low = onHand.flatMap((row) => {
    const store = storeById.get(row.storeId);
    const item = itemById.get(row.itemId);
    if (!store || store.status !== "active" || !item || item.status !== "active") return [];
    if (!isLowStock(row.qtyMilli, item.reorderLevelMilli)) return [];
    return [{ store, item, qty: row.qtyMilli }];
  });
  low.sort(
    (a, b) =>
      Number(b.qty <= 0n) - Number(a.qty <= 0n) ||
      a.store.name.localeCompare(b.store.name) ||
      a.item.name.localeCompare(b.item.name),
  );
  const shown = low.slice(0, LOW_STOCK_ROWS);
  return {
    lowItems: low.length,
    outOfStock: low.filter((l) => l.qty <= 0n).length,
    rows: shown.map((l) => ({
      store: l.store.name,
      item: l.item.name,
      onHand: qtyText(l.qty, l.item.unit),
      reorderLevel: qtyText(l.item.reorderLevelMilli, l.item.unit),
      outOfStock: l.qty <= 0n,
    })),
    more: low.length - shown.length,
  };
}
