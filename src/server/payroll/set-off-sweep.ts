import "server-only";

import { createAdminSupabase } from "@/server/supabase/admin";

import { SET_OFF_BUCKET } from "./set-off";

/**
 * Deletes set-off agreement uploads that never became a scan (slice LW.1): objects in the private
 * set-off-agreements bucket at least 2 hours old that no set_off_agreement_files row names.
 * `public.orphan_set_off_agreement_objects` (the secret key only) lists them; they are deleted
 * through the Storage API. Run daily by the existing /api/cron/contract-documents job. Logs counts
 * only, never paths.
 */

export const ORPHAN_SET_OFF_MINUTES = 120;

const PASS = 500;
const MAX_PASSES = 20;

export async function runSetOffUploadSweep(): Promise<{ deleted: number }> {
  const admin = createAdminSupabase();
  let deleted = 0;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const { data, error } = await admin.rpc("orphan_set_off_agreement_objects", {
      p_older_than_minutes: ORPHAN_SET_OFF_MINUTES,
      p_limit: PASS,
    });
    if (error) throw new Error(`Could not list orphan agreement uploads (${error.code})`);
    const names = (data ?? []) as string[];
    if (names.length === 0) break;
    const { error: removeError } = await admin.storage.from(SET_OFF_BUCKET).remove(names);
    if (removeError) throw new Error(`Could not delete agreement uploads (${removeError.name})`);
    deleted += names.length;
    if (names.length < PASS) break;
  }
  return { deleted };
}
