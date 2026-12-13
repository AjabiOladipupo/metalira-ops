import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { teamInvitePath } from "@/lib/team";
import { errorSummary } from "@/lib/observability/scrub";
import { sendCompanyHoldEmail } from "@/server/email/company-hold";
import { emailAppUrl } from "@/server/email/config";
import { sendTeamInviteEmail } from "@/server/email/team";
import type { CompanyHoldKind } from "@/server/email/templates/company-hold";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * Slice AP.3: what the admin portal sends after a company action commits. The secret key is used
 * here only, to set a provisioned owner invite's token hash (private.platform_owner_invite_issue);
 * the token is made here and lives only in the emailed link, so no admin ever holds one.
 */

export type IssueOutcome = "sent" | "skipped" | "failed";

/**
 * Makes the provisioned company's owner invite link and emails it, in the customer app's own team
 * invite (from "Metalira", as Owner). Never throws; "failed" when the invite can't take a link or
 * the email fails (the admin presses Send again). The link is never shown to the admin.
 */
export async function issueOwnerInvite(inviteId: string): Promise<IssueOutcome> {
  try {
    const token = randomBytes(32).toString("hex");
    const hash = createHash("sha256").update(token).digest("hex");
    const { data, error } = await createAdminSupabase().rpc("platform_owner_invite_issue", {
      p_invite_id: inviteId,
      p_token_hash: hash,
    });
    if (error) throw new Error(error.code);
    const row = data?.[0];
    if (!row) throw new Error("no invite");
    const result = await sendTeamInviteEmail({
      to: row.email,
      inviteId,
      organisationName: row.organisation_name,
      inviterName: "Metalira",
      roleLabel: "Owner",
      inviteUrl: `${emailAppUrl()}${teamInvitePath(token)}`,
      expiresAt: new Date(row.expires_at),
    });
    return result.status === "sent" ? "sent" : "skipped";
  } catch (error) {
    console.error("admin.owner_invite_failed:", errorSummary(error));
    return "failed";
  }
}

export interface OwnerContact {
  email: string;
  name: string | null;
}

/**
 * Emails every owner of the company about a suspension or ban, or its lifting, once an address.
 * Returns how many went; never throws (a failure is logged by error name only).
 */
export async function notifyOwnersOfHold(
  organisationId: string,
  organisationName: string,
  kind: CompanyHoldKind,
  holdId: string,
  owners: readonly OwnerContact[],
): Promise<number> {
  let sent = 0;
  // Review L8: one email an address (a login listed twice gets one), keyed by the hold and the
  // kind, so a retry or a repeated action never sends it again.
  const addresses = [...new Set(owners.map((o) => o.email.toLowerCase()))].sort();
  for (const [index, to] of addresses.slice(0, 20).entries()) {
    try {
      const result = await sendCompanyHoldEmail({
        to,
        organisationId,
        organisationName,
        kind,
        holdId,
        index,
      });
      if (result.status === "sent") sent += 1;
    } catch (error) {
      console.error("admin.hold_notice_failed:", errorSummary(error));
    }
  }
  return sent;
}
