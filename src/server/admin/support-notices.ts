import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { errorSummary } from "@/lib/observability/scrub";
import { ROLE_LABELS, isRole } from "@/lib/roles";
import { teamInvitePath } from "@/lib/team";
import { emailAppUrl } from "@/server/email/config";
import { sendWorkerInviteEmail } from "@/server/email";
import { sendTeamInviteEmail } from "@/server/email/team";
import { setPasswordLinkTarget } from "@/server/identity/invite-password";
import { createAdminSupabase } from "@/server/supabase/admin";
import { APP_HOME_PATH } from "@/lib/auth/routes";

import { supportIssueSchema } from "./support-schemas";

/**
 * Slice AP.5: what the support desk sends after a fix commits. The secret key is used here only:
 * to give an invite support asked for its fresh link (private.platform_support_invite_issue; the
 * token is made here and lives only in the emailed link, so no admin ever holds one), and to ask
 * Supabase Auth to email a person's own address a link to choose a new password (the customer
 * app's own set-password link; an admin never sees or sets a password). Never throws.
 */

export type SupportSendOutcome = "sent" | "skipped" | "failed";

/** The team invite email takes a plain role label (letters and spaces, 40 at most). */
function inviteRoleLabel(role: string, customRole: string | null): string {
  if (customRole && /^[A-Za-z ]{1,40}$/.test(customRole)) return customRole;
  return isRole(role) ? ROLE_LABELS[role] : "Team member";
}

/** Makes the invite's new link and emails it, in the customer app's own invite email. */
export async function issueSupportInvite(linkId: string): Promise<SupportSendOutcome> {
  try {
    const token = randomBytes(32).toString("hex");
    const hash = createHash("sha256").update(token).digest("hex");
    const { data, error } = await createAdminSupabase().rpc("platform_support_invite_issue", {
      p_link_id: linkId,
      p_token_hash: hash,
    });
    if (error) throw new Error(error.code);
    const row = supportIssueSchema.parse(data);
    const base = emailAppUrl();
    const result =
      row.kind === "manager"
        ? await sendTeamInviteEmail({
            to: row.email,
            inviteId: row.invite_id,
            organisationName: row.organisation_name,
            inviterName: row.inviter_name,
            roleLabel: inviteRoleLabel(row.role, row.custom_role),
            inviteUrl: `${base}${teamInvitePath(token)}`,
            expiresAt: new Date(row.expires_at),
          })
        : await sendWorkerInviteEmail({
            to: row.email,
            firstName: row.first_name,
            organisationName: row.organisation_name,
            companyCode: row.company_code,
            staffId: row.staff_id,
            inviteUrl: `${base.replace(/\/+$/, "")}/m/invite/${token}`,
            expiresAt: new Date(row.expires_at),
            inviteId: row.invite_id,
          });
    return result.status === "sent" ? "sent" : "skipped";
  } catch (error) {
    console.error("admin.support_invite_failed:", errorSummary(error));
    return "failed";
  }
}

/**
 * Emails `email` a sign-in link that lands on the set-password page, as the customer app's own
 * "choose a password" link does (sendSetPasswordLink), through a client that keeps no session, so
 * nothing is set in the admin's browser.
 */
export async function sendSupportPasswordLink(email: string): Promise<SupportSendOutcome> {
  try {
    const { error } = await createAdminSupabase().auth.signInWithOtp({
      email,
      options: {
        shouldCreateUser: false,
        emailRedirectTo: await setPasswordLinkTarget(APP_HOME_PATH),
      },
    });
    if (error) throw new Error(error.code ?? "unknown");
    return "sent";
  } catch (error) {
    console.error("admin.support_password_link_failed:", errorSummary(error));
    return "failed";
  }
}
