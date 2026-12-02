import "server-only";

import { STATEMENTS_BUCKET } from "@/lib/billing/statement-files";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * Deletes statement uploads that never became an import (slice 6.4): objects in the private
 * bank-statements bucket at least 24 hours old (well past the 2-hour signed upload token, so an
 * import can't commit on an object between the listing and the delete; security review L5) that no bank_statement_imports row names (the tab
 * closed before "Import", or a refused file whose immediate delete failed).
 * `public.orphan_statement_objects` (the secret key only) lists them; they are deleted through
 * the Storage API. Run daily by the existing /api/cron/contract-documents job (no new cron).
 * Logs counts only, never paths.
 */

export const ORPHAN_STATEMENT_MINUTES = 1440;

const PASS = 500;
const MAX_PASSES = 20;

export async function runStatementUploadSweep(): Promise<{ deleted: number }> {
  const admin = createAdminSupabase();
  let deleted = 0;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const { data, error } = await admin.rpc("orphan_statement_objects", {
      p_older_than_minutes: ORPHAN_STATEMENT_MINUTES,
      p_limit: PASS,
    });
    if (error) throw new Error(`Could not list orphan statement uploads (${error.code})`);
    const names = (data ?? []) as string[];
    if (names.length === 0) break;
    const { error: removeError } = await admin.storage.from(STATEMENTS_BUCKET).remove(names);
    if (removeError) throw new Error(`Could not delete statement uploads (${removeError.name})`);
    deleted += names.length;
    if (names.length < PASS) break;
  }
  return { deleted };
}
