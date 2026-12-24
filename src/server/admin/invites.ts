import "server-only";

import { createHash, randomBytes, randomUUID } from "node:crypto";

import { ADMIN_ROLE_LABELS, isAdminRole, type AdminRole } from "@/lib/admin/roles";
import { formatDateTime } from "@/lib/dates";
import { errorSummary } from "@/lib/observability/scrub";
import { emailAppUrl } from "@/server/email/config";
import { sendAdminInviteEmail } from "@/server/email/admin-invite";
import { maskEmail } from "@/server/email/send";
import { notifyTwoStep } from "@/server/identity/two-step-notices";
import { createAdminSupabase } from "@/server/supabase/admin";

import { ADMIN_PATHS } from "./paths";

/**
 * Slice AP.1 (owner decision, 13 Dec 2026, update 2): admin invites. The token is made here, on
 * the server, and only its sha256 reaches the database, through a function only the secret key
 * may call (private.platform_admin_invite_issue). No admin ever holds a token, so nobody can
 * plant one. The raw token lives only in the emailed link and, for 30 minutes while the person
 * signs in, an httpOnly cookie on /admin.
 */

/** 32 random bytes, base64url: the join link's last path part. */
export function newAdminInviteToken(): string {
  return randomBytes(32).toString("base64url");
}

export function adminInviteTokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** A join link's token as the page receives it: 43 base64url characters, else null. */
export function cleanAdminInviteToken(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}

/**
 * Issues a fresh link for an invite that owes one and emails it. Returns false (never throws)
 * when the invite can't take a link or the email fails; the admin can press Resend.
 */
export async function issueAdminInvite(inviteId: string): Promise<boolean> {
  try {
    const token = newAdminInviteToken();
    const hash = adminInviteTokenHash(token);
    const admin = createAdminSupabase();
    const { data, error } = await admin.rpc("platform_admin_invite_issue", {
      p_invite_id: inviteId,
      p_token_hash: hash,
    });
    if (error) throw new Error(error.code);
    const row = data?.[0];
    if (!row || !isAdminRole(row.role)) throw new Error("no invite");
    // Review L3: a login being (re-)added sets up a fresh authenticator code.
    if (row.login_user_id)
      await resetAdminFactors(row.login_user_id, "invited to the admin portal");
    await sendAdminInviteEmail({
      to: row.email,
      inviteId,
      tokenHashPrefix: hash.slice(0, 16),
      roleLabel: ADMIN_ROLE_LABELS[row.role],
      joinUrl: `${emailAppUrl()}${ADMIN_PATHS.join}/${token}`,
      expires: formatDateTime(row.expires_at),
    });
    return true;
  } catch (error) {
    console.error("admin.invite_issue_failed:", errorSummary(error));
    return false;
  }
}

/**
 * Review L3: a clean start for a login that is invited to, or removed from, the portal: its phone apps go, so a
 * lost one never blocks a re-add and an old one never opens the portal again.
 *
 * Slice 2.6a (review M2): not the phone apps of somebody who also uses them to sign in as a manager. The
 * database keeps those (null), since a company's own resets have their own rules; the person then opens the
 * portal with the same phone app. When any go it also ends their sessions, writes the platform log and
 * their companies' history, and the person is emailed. Best effort: false (logged) on any error.
 */
export async function resetAdminFactors(userId: string, reason: string): Promise<boolean> {
  try {
    const { data, error } = await createAdminSupabase().rpc("platform_admin_clear_devices", {
      p_user_id: userId,
      p_reason: reason,
    });
    if (error) throw new Error(error.code);
    if (data) await notifyTwoStep("portal_removed", userId, randomUUID());
    return true;
  } catch (error) {
    console.error("admin.factor_reset_failed:", errorSummary(error));
    return false;
  }
}

export interface AdminInviteView {
  email: string;
  role: AdminRole;
  hasLogin: boolean;
  workerLogin: boolean;
  expiresAt: string;
}

/** What a live join link opens, or null (unknown, used, cancelled or expired). */
export async function lookupAdminInvite(token: string): Promise<AdminInviteView | null> {
  try {
    const { data, error } = await createAdminSupabase().rpc("platform_admin_invite_lookup", {
      p_token_hash: adminInviteTokenHash(token),
    });
    if (error) throw new Error(error.code);
    const row = data?.[0];
    if (!row || !isAdminRole(row.role)) return null;
    return {
      email: row.email,
      role: row.role,
      hasLogin: row.has_login,
      workerLogin: row.worker_login,
      expiresAt: row.expires_at,
    };
  } catch (error) {
    console.error("admin.invite_lookup_failed:", errorSummary(error));
    return null;
  }
}

/**
 * Makes the login for an invited address that has none (the token proves the person reads that
 * inbox, as an emailed set-password link does). The password counts at once (password_set_at
 * after the confirmation, slice 1.13). Returns false when the address already has a login.
 */
export async function createInvitedLogin(input: {
  email: string;
  password: string;
  fullName: string;
}): Promise<boolean> {
  const admin = createAdminSupabase();
  const { data, error } = await admin.auth.admin.createUser({
    email: input.email,
    password: input.password,
    email_confirm: true,
    user_metadata: { full_name: input.fullName },
  });
  if (error || !data.user) {
    console.error(`admin.invite_login_failed: ${maskEmail(input.email)}`, errorSummary(error));
    return false;
  }
  const confirmedAt = Date.parse(data.user.email_confirmed_at ?? "") || Date.now();
  const marked = await admin.auth.admin.updateUserById(data.user.id, {
    app_metadata: {
      password_set_at: new Date(Math.max(confirmedAt, Date.now()) + 1000).toISOString(),
    },
  });
  if (marked.error) {
    console.error("admin.invite_login_mark_failed:", errorSummary(marked.error));
    return false;
  }
  return true;
}
