import "server-only";

import { PURCHASE_QUOTES_BUCKET } from "@/lib/purchases";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * Deletes quotes that no purchase request carries (slice 6.2): objects in the private
 * purchase-quotes bucket at least a day old. Run daily by /api/cron/contract-documents. Logs
 * counts only, never paths.
 */
const PASS = 500;
const MAX_PASSES = 20;

export async function runPurchaseQuoteSweep(): Promise<{ deleted: number }> {
  const admin = createAdminSupabase();
  let deleted = 0;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const { data, error } = await admin.rpc("orphan_purchase_quote_objects", {
      p_older_than_minutes: 24 * 60,
      p_limit: PASS,
    });
    if (error) throw new Error(`Could not list orphan quotes (${error.code})`);
    const names = (data ?? []) as string[];
    if (names.length === 0) break;
    const { error: removeError } = await admin.storage.from(PURCHASE_QUOTES_BUCKET).remove(names);
    if (removeError) throw new Error(`Could not delete quotes (${removeError.name})`);
    deleted += names.length;
    if (names.length < PASS) break;
  }
  return { deleted };
}
