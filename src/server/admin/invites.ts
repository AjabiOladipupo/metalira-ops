import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { ADMIN_ROLE_LABELS, isAdminRole, type AdminRole } from "@/lib/admin/roles";
import { formatDateTime } from "@/lib/dates";
import { errorSummary } from "@/lib/observability/scrub";
import { emailAppUrl } from "@/server/email/config";
import { sendAdminInviteEmail } from "@/server/email/admin-invite";
import { maskEmail } from "@/server/email/send";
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
 * Review L3: removes every MFA factor of a login (secret key) and logs it in the platform log.
 * Used when an admin is removed and when a login that isn't an admin now is invited, so a lost
 * authenticator never blocks a re-add and an old one never opens the portal again. Best effort:
 * returns false (logged) on any error.
 */
export async function resetAdminFactors(userId: string, reason: string): Promise<boolean> {
  try {
    const admin = createAdminSupabase();
    const listed = await admin.auth.admin.mfa.listFactors({ userId });
    if (listed.error) throw new Error(listed.error.code ?? "list");
    const factors = listed.data?.factors ?? [];
    for (const f of factors) {
      const gone = await admin.auth.admin.mfa.deleteFactor({ id: f.id, userId });
      if (gone.error) throw new Error(gone.error.code ?? "delete");
    }
    if (factors.length > 0) {
      const logged = await admin.rpc("platform_admin_log_factor_reset", {
        p_user: userId,
        p_reason: reason,
        p_factors: factors.length,
      });
      if (logged.error) throw new Error(logged.error.code);
    }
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
