import "server-only";

import { formatDateTime } from "@/lib/dates";
import { errorSummary } from "@/lib/observability/scrub";
import { sendAdminMfaLockedEmail } from "@/server/email/admin-mfa-locked";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * Slice AP.1 (security review M2): emails the owner admins about each admin login locked after 5
 * wrong codes in 15 minutes, at most once a login in 24 hours (the database hands each lock out
 * once). Called after a lock the app sees and on every admin sign-in attempt, so a lock the Auth
 * hook made (codes tried straight against the Auth API) is emailed too. Best effort.
 */
export async function sendMfaLockNotices(): Promise<void> {
  try {
    const { data, error } = await createAdminSupabase().rpc("platform_admin_mfa_lock_notices");
    if (error) throw new Error(error.code);
    for (const row of data ?? []) {
      try {
        await sendAdminMfaLockedEmail({
          to: row.owner_email,
          lockId: row.lock_id,
          lockedEmail: row.locked_email,
          until: formatDateTime(row.locked_until),
        });
      } catch (sendError) {
        console.error("admin.mfa_lock_email_failed:", errorSummary(sendError));
      }
    }
  } catch (err) {
    console.error("admin.mfa_lock_notices_failed:", errorSummary(err));
  }
}
