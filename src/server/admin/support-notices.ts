import "server-only";

import { createHash, randomBytes } from "node:crypto";

import type { SupportInviteOutcome } from "@/lib/admin/support";
import { errorSummary } from "@/lib/observability/scrub";
import { ROLE_LABELS, isRole } from "@/lib/roles";
import { teamInvitePath } from "@/lib/team";
import { emailAppUrl } from "@/server/email/config";
import { sendWorkerInviteEmail } from "@/server/email";
import { sendSupportNoticeEmail } from "@/server/email/support-notice";
import { sendTeamInviteEmail } from "@/server/email/team";
import type { SupportNoticeKind } from "@/server/email/templates/support-notice";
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

export type { SupportInviteOutcome } from "@/lib/admin/support";

/** The team invite email takes a plain role label (letters and spaces, 40 at most). */
function inviteRoleLabel(role: string, customRole: string | null): string {
  if (customRole && /^[A-Za-z ]{1,40}$/.test(customRole)) return customRole;
  return isRole(role) ? ROLE_LABELS[role] : "Team member";
}

/**
 * Makes the invite's new link, emails it in the customer app's own invite email, and only when it
 * went does the invite take the link (review L3: an email that fails leaves the old link working).
 */
export async function issueSupportInvite(linkId: string): Promise<SupportInviteOutcome> {
  const admin = createAdminSupabase();
  const token = randomBytes(32).toString("hex");
  const hash = createHash("sha256").update(token).digest("hex");
  let row: ReturnType<typeof supportIssueSchema.parse>;
  try {
    const { data, error } = await admin.rpc("platform_support_invite_issue", {
      p_link_id: linkId,
      p_token_hash: hash,
    });
    if (error) throw new Error(error.code);
    row = supportIssueSchema.parse(data);
  } catch (error) {
    console.error("admin.support_invite_issue_failed:", errorSummary(error));
    return "issue_failed";
  }
  try {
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
    if (result.status !== "sent") return "skipped";
  } catch (error) {
    console.error("admin.support_invite_email_failed:", errorSummary(error));
    return "email_failed";
  }
  const { error } = await admin.rpc("platform_support_invite_commit", { p_link_id: linkId });
  if (error) {
    console.error("admin.support_invite_commit_failed:", error.code ?? "unknown");
    return "commit_failed";
  }
  return "sent";
}

/**
 * Emails `email` a sign-in link that lands on the set-password page, as the customer app's own
 * "choose a password" link does (sendSetPasswordLink), through a client that keeps no session, so
 * nothing is set in the admin's browser.
 */
export async function sendSupportPasswordLink(
  email: string,
  logId: number,
): Promise<"sent" | "failed"> {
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
    // Review L2: the log says it didn't go, and it stops counting against the person's 3 a day.
    const marked = await createAdminSupabase().rpc("platform_support_password_link_failed", {
      p_log_id: logId,
    });
    if (marked.error) console.error("admin.support_password_link_mark_failed:", marked.error.code);
    return "failed";
  }
}

/**
 * Re-review N-L1: the address of a login the support desk may send a password link to, read here
 * with the secret key (after the database's dry run passed every check), so the customer app's own
 * email link limit is checked before the logged call. Never shown to the admin. Null when unknown.
 */
export async function supportLoginEmail(userId: string): Promise<string | null> {
  try {
    const { data, error } = await createAdminSupabase().auth.admin.getUserById(userId);
    if (error) throw new Error(error.code ?? "unknown");
    return data.user?.email?.toLowerCase() ?? null;
  } catch (error) {
    console.error("admin.support_login_email_failed:", errorSummary(error));
    return null;
  }
}

/**
 * Review M2, L7: tells a login's own address that Metalira support unlocked its sign-in or signed
 * it out everywhere. Never throws.
 */
export async function sendSupportNotice(
  kind: SupportNoticeKind,
  to: string,
  organisationName: string,
  logId: number,
): Promise<void> {
  try {
    await sendSupportNoticeEmail({ to, organisationName, kind, logId });
  } catch (error) {
    console.error("admin.support_notice_failed:", errorSummary(error));
  }
}
