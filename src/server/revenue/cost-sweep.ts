import "server-only";

import { COST_EVIDENCE_BUCKET } from "@/lib/revenue/costs";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * Deletes cost evidence uploads that never became a file (slice 7.1, security review M1): objects
 * in the private cost-evidence bucket at least a day old that no cost_evidence_files row names (the
 * tab closed between the upload and Log the cost, or a refused file whose immediate delete failed),
 * then forgets started uploads over a day old. `public.orphan_cost_evidence_objects` and
 * `public.prune_cost_evidence_uploads` take the secret key only; objects are deleted through the
 * Storage API, because Storage refuses deletes in SQL. Run daily by the existing
 * /api/cron/contract-documents job, as L2.16's certificate sweep. Logs counts only, never paths.
 */

export const ORPHAN_COST_EVIDENCE_MINUTES = 24 * 60;

const PASS = 500;
const MAX_PASSES = 20;

export async function runCostEvidenceSweep(): Promise<{ deleted: number; forgotten: number }> {
  const admin = createAdminSupabase();
  let deleted = 0;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const { data, error } = await admin.rpc("orphan_cost_evidence_objects", {
      p_older_than_minutes: ORPHAN_COST_EVIDENCE_MINUTES,
      p_limit: PASS,
    });
    if (error) throw new Error(`Could not list orphan cost uploads (${error.code})`);
    const names = (data ?? []) as string[];
    if (names.length === 0) break;
    const { error: removeError } = await admin.storage.from(COST_EVIDENCE_BUCKET).remove(names);
    if (removeError) throw new Error(`Could not delete cost uploads (${removeError.name})`);
    deleted += names.length;
    if (names.length < PASS) break;
  }
  const { data: forgotten, error } = await admin.rpc("prune_cost_evidence_uploads", {
    p_older_than_minutes: ORPHAN_COST_EVIDENCE_MINUTES + 60,
  });
  if (error) throw new Error(`Could not forget old cost uploads (${error.code})`);
  return { deleted, forgotten: Number(forgotten ?? 0) };
}
