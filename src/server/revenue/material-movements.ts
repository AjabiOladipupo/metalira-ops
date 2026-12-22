import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { toKobo } from "@/lib/money";
import { addMonths, type Month } from "@/lib/revenue/costs";
import type { MaterialMovementInput } from "@/lib/revenue/margins";
import { readAllPages } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

/**
 * 7.2's issues and returns, read for the margins (7.5) and the overhead pool (7.7 review M1:
 * issues to an office are overhead). Shared by `margins.ts` and `overhead.ts`.
 */

type Client = SupabaseClient<Database>;

function lastDay(month: Month): string {
  const next = new Date(`${addMonths(month, 1)}T00:00:00Z`);
  next.setUTCDate(0);
  return next.toISOString().slice(0, 10);
}

type MovementRow = Pick<
  Database["public"]["Tables"]["stock_movements"]["Row"],
  | "id"
  | "kind"
  | "store_id"
  | "item_id"
  | "site_id"
  | "movement_date"
  | "qty_milli"
  | "value_kobo"
  | "cost_entry_id"
>;

/** Issues to sites and returns from them in the range, read page by page under RLS. */
export async function loadMaterialMovements(
  supabase: Client,
  organisationId: string,
  from: Month,
  to: Month,
): Promise<MaterialMovementInput[]> {
  const { data, error } = await readAllPages<MovementRow>(
    async (after, limit) => {
      let q = supabase
        .from("stock_movements")
        .select(
          "id, kind, store_id, item_id, site_id, movement_date, qty_milli, value_kobo, cost_entry_id",
        )
        .eq("organisation_id", organisationId)
        .in("kind", ["issue", "return"])
        .gte("movement_date", from)
        .lte("movement_date", lastDay(to))
        .order("id")
        .limit(limit);
      if (after) q = q.gt("id", after);
      return q;
    },
    (row) => row.id,
  );
  if (error) throw new Error(`Could not read stock movements (${error.code})`);
  return data
    .filter((m) => m.site_id !== null)
    .map((m) => ({
      id: m.id,
      kind: m.kind === "return" ? "return" : "issue",
      storeId: m.store_id,
      itemId: m.item_id,
      siteId: m.site_id ?? "",
      date: m.movement_date,
      qtyMilli: BigInt(m.qty_milli),
      valueKobo: toKobo(m.value_kobo),
      costEntryId: m.cost_entry_id,
    }));
}

/** The company's offices (`sites.kind = 'office'`), read under RLS: their costs are overhead. */
export async function loadOfficeSiteIds(
  supabase: Client,
  organisationId: string,
): Promise<Set<string>> {
  const { data, error } = await readAllPages(
    (after, limit) => {
      let q = supabase
        .from("sites")
        .select("id")
        .eq("organisation_id", organisationId)
        .eq("kind", "office");
      if (after !== null) q = q.gt("id", after);
      return q.order("id").limit(limit);
    },
    (row) => row.id,
  );
  if (error) throw new Error(`Could not read offices (${error.code})`);
  return new Set(data.map((s) => s.id));
}
