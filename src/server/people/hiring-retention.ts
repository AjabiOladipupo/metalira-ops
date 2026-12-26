import "server-only";

import { CV_BUCKET } from "@/lib/hiring";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * Slice 5.4a: the daily keeping rules (run by /api/cron/contract-documents). An unsuccessful application
 * is deleted 6 months from the decision, then its CV, which no row names any more, is removed from the
 * store. Logs counts only.
 */
const PASS = 500;
const MAX_PASSES = 20;

export async function runApplicantRetention(): Promise<{ deleted: number; files: number }> {
  const admin = createAdminSupabase({ channel: "system" });
  let deleted = 0;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const { data, error } = await admin.rpc("purge_job_applicants", { p_limit: PASS });
    if (error) throw new Error(`Could not delete old applications (${error.code})`);
    const counts = data as { decided: number; deleted: number };
    deleted += counts.deleted;
    if (counts.deleted < PASS && counts.decided < PASS) break;
  }
  let files = 0;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const { data, error } = await admin.rpc("orphan_applicant_cv_objects", { p_limit: PASS });
    if (error) throw new Error(`Could not list unused CVs (${error.code})`);
    const names = (data ?? []) as string[];
    if (names.length === 0) break;
    const { error: removeError } = await admin.storage.from(CV_BUCKET).remove(names);
    if (removeError) throw new Error(`Could not delete CVs (${removeError.name})`);
    files += names.length;
    if (names.length < PASS) break;
  }
  // The public page's counts of tries (slice 5.4b) are kept a day.
  const pruned = await admin.rpc("prune_applicant_tries");
  if (pruned.error) throw new Error(`Could not clear old tries (${pruned.error.code})`);
  return { deleted, files };
}
