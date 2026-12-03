import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { INVITE_SKIP_TEXT } from "@/lib/bulk-approve";
import type { Database } from "@/types/db";

import { getCompany } from "./company-data";
import { sendAndCommitResends, type InviteBulkPreview } from "./worker-invite-bulk";
import { inviteOrigin, loadRecipients } from "./worker-invites";

/**
 * Step 2 of a bulk resend (slice U.2), after `inviteBulkSpec` claimed the emails: emails each
 * claimed worker a new link and records only the ones that went out. Shared by the Invites
 * screen's action and Lira's resend card (slice L2.6), with the person's own client. Never
 * throws: if anything fails, every claimed worker keeps their earlier link and is reported as not
 * sent. Logs error names only.
 */
export async function finishResends(
  supabase: SupabaseClient<Database>,
  organisationId: string | null,
  claimed: InviteBulkPreview,
): Promise<InviteBulkPreview> {
  if (claimed.action !== "resend" || claimed.done.length === 0) return claimed;
  try {
    const company = organisationId ? await getCompany(organisationId) : null;
    const outcome = company
      ? await sendAndCommitResends(
          supabase,
          company.id,
          claimed.done,
          await loadRecipients(
            supabase,
            company.id,
            claimed.done.map((w) => w.workerId),
          ),
          company,
          await inviteOrigin(),
        )
      : { resent: [], notSent: [] };
    return {
      ...claimed,
      done: outcome.resent,
      skipped: [...claimed.skipped, ...outcome.notSent],
    };
  } catch (error) {
    console.error(
      "worker_invite.bulk_send_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
    // Nothing recorded: every claimed worker keeps their earlier link.
    return {
      ...claimed,
      done: [],
      skipped: [
        ...claimed.skipped,
        ...claimed.done.map((w) => ({
          ...w,
          code: "not_sent" as const,
          reason: INVITE_SKIP_TEXT.not_sent,
        })),
      ],
    };
  }
}
