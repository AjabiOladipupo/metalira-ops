import "server-only";

import { STAFF_DOCUMENTS_BUCKET } from "@/lib/staff-documents";
import { createAdminSupabase } from "@/server/supabase/admin";

const PASS = 500;
const MAX_PASSES = 20;

/**
 * Deletes staff document uploads at least 2 hours old that no record names (the tab closed before Add, or
 * a refused file whose delete failed), from the daily contract-documents job. Counts only in the log.
 */
export async function runStaffDocumentSweep(): Promise<{ deleted: number }> {
  const admin = createAdminSupabase();
  let deleted = 0;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const { data, error } = await admin.rpc("orphan_staff_document_objects", { p_limit: PASS });
    if (error) throw new Error(`Could not list staff document uploads (${error.code})`);
    const names = (data ?? []) as string[];
    if (names.length === 0) break;
    const removed = await admin.storage.from(STAFF_DOCUMENTS_BUCKET).remove(names);
    if (removed.error) throw new Error(`Could not delete uploads (${removed.error.name})`);
    deleted += names.length;
    if (names.length < PASS) break;
  }
  return { deleted };
}
