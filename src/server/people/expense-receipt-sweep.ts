import "server-only";

import { EXPENSE_RECEIPTS_BUCKET } from "@/lib/expenses";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * Deletes receipt photos that never got a claim (slice 3.2): objects in the private
 * expense-receipts bucket at least a day old that no expense_receipts row names. Run daily by
 * /api/cron/contract-documents, as the cost-evidence sweep. Logs counts only, never paths.
 */
const PASS = 500;
const MAX_PASSES = 20;

export async function runExpenseReceiptSweep(): Promise<{ deleted: number }> {
  const admin = createAdminSupabase();
  let deleted = 0;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const { data, error } = await admin.rpc("orphan_expense_receipt_objects", {
      p_older_than_minutes: 24 * 60,
      p_limit: PASS,
    });
    if (error) throw new Error(`Could not list orphan receipts (${error.code})`);
    const names = (data ?? []) as string[];
    if (names.length === 0) break;
    const { error: removeError } = await admin.storage.from(EXPENSE_RECEIPTS_BUCKET).remove(names);
    if (removeError) throw new Error(`Could not delete receipts (${removeError.name})`);
    deleted += names.length;
    if (names.length < PASS) break;
  }
  return { deleted };
}
