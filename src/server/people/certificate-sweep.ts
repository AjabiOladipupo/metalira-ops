import "server-only";

import { CERTIFICATES_BUCKET } from "@/lib/certificates/presets";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * Deletes certificate uploads that never became a file (slice L2.16, security review M2): objects
 * in the private certificates bucket at least 2 hours old that no certificate_files row names (the
 * tab closed between the upload and Add, or a refused file whose immediate delete failed).
 * `public.orphan_certificate_objects` (the secret key only) lists them; they are deleted through
 * the Storage API, because Storage refuses deletes in SQL. Run daily by the existing
 * /api/cron/contract-documents job, as the relief-proof sweep. Logs counts only, never paths.
 */

export const ORPHAN_CERTIFICATE_MINUTES = 120;

const PASS = 500;
const MAX_PASSES = 20;

export async function runCertificateUploadSweep(): Promise<{ deleted: number }> {
  const admin = createAdminSupabase();
  let deleted = 0;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const { data, error } = await admin.rpc("orphan_certificate_objects", {
      p_older_than_minutes: ORPHAN_CERTIFICATE_MINUTES,
      p_limit: PASS,
    });
    if (error) throw new Error(`Could not list orphan certificate uploads (${error.code})`);
    const names = (data ?? []) as string[];
    if (names.length === 0) break;
    const { error: removeError } = await admin.storage.from(CERTIFICATES_BUCKET).remove(names);
    if (removeError) throw new Error(`Could not delete certificate uploads (${removeError.name})`);
    deleted += names.length;
    if (names.length < PASS) break;
  }
  return { deleted };
}
