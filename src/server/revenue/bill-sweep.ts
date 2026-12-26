import "server-only";

import { BILL_INVOICE_BUCKET } from "@/lib/suppliers/bills";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * Deletes invoice uploads over a day old that no bill used (slice 6.3a). Run daily by the
 * /api/cron/contract-documents job, beside the cost evidence sweep. Logs counts only.
 */
export async function runBillFileSweep(): Promise<{ deleted: number }> {
  const admin = createAdminSupabase();
  let deleted = 0;
  for (let pass = 0; pass < 20; pass += 1) {
    const { data, error } = await admin.rpc("unused_supplier_bill_files", { p_limit: 500 });
    if (error) throw new Error(`Could not list unused invoice uploads (${error.code})`);
    if (data.length === 0) break;
    const removed = await admin.storage
      .from(BILL_INVOICE_BUCKET)
      .remove(data.map((f) => f.storage_path));
    if (removed.error) throw new Error(`Could not delete invoice uploads (${removed.error.name})`);
    const forgotten = await admin.rpc("forget_supplier_bill_files", {
      p_file_ids: data.map((f) => f.file_id),
    });
    if (forgotten.error) {
      throw new Error(`Could not forget invoice uploads (${forgotten.error.code})`);
    }
    deleted += forgotten.data ?? 0;
    if (data.length < 500) break;
  }
  return { deleted };
}
