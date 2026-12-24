"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";

import { adminRefusalMessage, ADMIN_SOMETHING_WRONG } from "@/lib/admin/refusals";
import { isAdminRole } from "@/lib/admin/roles";
import { passwordTrusted, PASSWORD_SET_AT_KEY } from "@/lib/auth/amr";
import { isWorkerAppMetadata } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { createServerSupabase } from "@/lib/supabase/server";
import type { FormState } from "@/server/identity/form-state";
import {
  beginPasswordSignIn,
  clearPasswordFailures,
  notifyPasswordLock,
  passwordLimitAddress,
  recordPasswordFailure,
} from "@/server/identity/password-sign-in-limit";
import { formFields } from "@/server/identity/schemas";

import {
  adminInviteTokenHash,
  cleanAdminInviteToken,
  createInvitedLogin,
  issueAdminInvite,
  lookupAdminInvite,
  resetAdminFactors,
} from "./invites";
import {
  adminAddSchema,
  adminChangeRoleSchema,
  adminInviteIdSchema,
  adminJoinCreateSchema,
  adminJoinSignInSchema,
  adminRemoveSchema,
  adminRequestSchema,
  adminSignInSchema,
  adminTotpCodeSchema,
  adminTotpEnrolSchema,
} from "./schemas";
import { ADMIN_JOIN_COOKIE, ADMIN_JOIN_COOKIE_MAX_AGE, ADMIN_PATHS } from "./paths";
import { sendMfaLockNotices } from "./mfa-locks";
import { hasVerifiedTotp, loadAdminState, requireAdmin } from "./session";

/**
 * Slice AP.1: the admin portal's Server Functions. Every one validates its input with Zod and
 * calls the database as the signed-in person (publishable key, their session); the database
 * checks the admin's role, the aal2 session and the second-admin rule in every function. The
 * secret key is used only in ./invites (issuing a join link and making an invited login).
 */

const TOO_MANY = "Too many attempts. Wait a few minutes and try again.";
const NO_MATCH = "That email and password don't match an admin account.";
const BAD_CODE = "That code didn't work. Check your authenticator app and try again.";
const LOCKED =
  "Too many wrong codes. This login is signed out everywhere: wait 15 minutes, then sign in again.";

function invalid(error: z.ZodError, values: Record<string, string> = {}): FormState {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? "");
    if (key && !fieldErrors[key]) fieldErrors[key] = issue.message;
  }
  return { ok: false, fieldErrors, values };
}

/** The result of a team action, shown above the lists. */
export type AdminActionState = { ok: boolean; message: string } | null;

async function joinCookieToken(): Promise<string | null> {
  return cleanAdminInviteToken((await cookies()).get(ADMIN_JOIN_COOKIE)?.value);
}

async function setJoinCookie(token: string): Promise<void> {
  (await cookies()).set(ADMIN_JOIN_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/admin",
    maxAge: ADMIN_JOIN_COOKIE_MAX_AGE,
  });
}

/**
 * Password sign-in, with 9.0's attempt counter (the same per-address and per-visitor limits as
 * the manager sign-in). A login that isn't an admin gets the same line as a wrong password and is
 * signed out of this browser only.
 */
async function passwordSignIn(email: string, password: string): Promise<string | null> {
  const requestHeaders = await headers();
  const attemptId = await beginPasswordSignIn(email, passwordLimitAddress(requestHeaders));
  if (!attemptId) return TOO_MANY;
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error || !data.user) {
    if (error && (error.status === 429 || error.code === "over_request_rate_limit"))
      return TOO_MANY;
    const lockId = await recordPasswordFailure(attemptId);
    if (lockId) after(() => notifyPasswordLock(lockId, email));
    return NO_MATCH;
  }
  await clearPasswordFailures(attemptId);
  // A worker app login, or a password chosen before the address was confirmed (slice 1.13),
  // opens nothing here.
  if (
    isWorkerAppMetadata(data.user.app_metadata) ||
    !passwordTrusted(data.user.app_metadata?.[PASSWORD_SET_AT_KEY], data.user.email_confirmed_at)
  ) {
    await supabase.auth.signOut({ scope: "local" });
    return NO_MATCH;
  }
  return null;
}

/** Where a signed-in password session goes next: the code step it needs. */
async function nextAfterPassword(): Promise<never> {
  const supabase = await createServerSupabase();
  redirect((await hasVerifiedTotp(supabase)) ? ADMIN_PATHS.verify : ADMIN_PATHS.enroll);
}

export async function adminSignInAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const fields = formFields(formData);
  const values = { email: fields.email ?? "" };
  const parsed = adminSignInSchema.safeParse(fields);
  if (!parsed.success) return invalid(parsed.error, values);

  // Locks found by the Auth hook (codes tried straight against the Auth API) are emailed from here.
  after(() => sendMfaLockNotices());
  const refused = await passwordSignIn(parsed.data.email, parsed.data.password);
  if (refused) return { ok: false, formError: refused, values };

  const supabase = await createServerSupabase();
  const me = await supabase.rpc("platform_admin_me");
  if (me.error || !isAdminRole(me.data)) {
    await supabase.auth.signOut({ scope: "local" });
    return { ok: false, formError: NO_MATCH, values };
  }
  return nextAfterPassword();
}

/** Join link, address with a login: sign in with its password, then the code step. */
export async function joinSignInAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const fields = formFields(formData);
  // Review M1: the token rides only the httpOnly cookie, never a form or the address bar.
  const token = await joinCookieToken();
  const parsed = adminJoinSignInSchema.safeParse(fields);
  if (!token) return { ok: false, formError: adminRefusalMessage("MLPAF") };
  if (!parsed.success) return invalid(parsed.error);
  const invite = await lookupAdminInvite(token);
  if (!invite || !invite.hasLogin || invite.workerLogin) {
    return { ok: false, formError: adminRefusalMessage("MLPAF") };
  }
  const refused = await passwordSignIn(invite.email, parsed.data.password);
  if (refused)
    return { ok: false, formError: refused === NO_MATCH ? "That password didn't work." : refused };
  await setJoinCookie(token);
  return nextAfterPassword();
}

/** Join link, address with no login: choose a name and password, then the code step. */
export async function joinCreateLoginAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const fields = formFields(formData);
  const values = { fullName: fields.fullName ?? "" };
  const token = await joinCookieToken();
  const parsed = adminJoinCreateSchema.safeParse(fields);
  if (!token) return { ok: false, formError: adminRefusalMessage("MLPAF") };
  if (!parsed.success) return invalid(parsed.error, values);
  const invite = await lookupAdminInvite(token);
  if (!invite || invite.hasLogin) return { ok: false, formError: adminRefusalMessage("MLPAF") };
  const made = await createInvitedLogin({
    email: invite.email,
    password: parsed.data.password,
    fullName: parsed.data.fullName,
  });
  if (!made) return { ok: false, formError: ADMIN_SOMETHING_WRONG, values };
  const refused = await passwordSignIn(invite.email, parsed.data.password);
  if (refused) return { ok: false, formError: refused, values };
  await setJoinCookie(token);
  return nextAfterPassword();
}

/** After a code: accept a join link held in the cookie, record the sign-in, open the portal. */
async function afterCode(): Promise<FormState> {
  const supabase = await createServerSupabase();
  const token = await joinCookieToken();
  if (token) {
    // Re-review L3: the cookie goes either way, and a login that is already an admin never tries
    // an invite (a planted cookie can't stop an admin signing in).
    (await cookies()).delete({ name: ADMIN_JOIN_COOKIE, path: "/admin" });
    const me = await supabase.rpc("platform_admin_me");
    if (!isAdminRole(me.data)) {
      const accepted = await supabase.rpc("platform_admin_invite_accept", {
        p_token_hash: adminInviteTokenHash(token),
      });
      if (accepted.error) return { ok: false, formError: adminRefusalMessage(accepted.error.code) };
    }
  }
  const logged = await supabase.rpc("platform_admin_record_sign_in");
  if (logged.error) {
    await supabase.auth.signOut({ scope: "local" });
    return { ok: false, formError: NO_MATCH };
  }
  redirect(ADMIN_PATHS.home);
}

/** May this session set up or use a code here: an admin, or someone holding a join link. */
async function codeStepAllowed(): Promise<boolean> {
  const state = await loadAdminState();
  if (state.kind === "needs_code" || state.kind === "admin") return true;
  if (state.kind !== "not_admin") return false;
  const token = await joinCookieToken();
  return Boolean(token && (await lookupAdminInvite(token)));
}

type Supabase = Awaited<ReturnType<typeof createServerSupabase>>;

/** Review M2: the login's code step is locked (5 wrong codes in 15 minutes). Fails closed. */
async function codeLocked(supabase: Supabase): Promise<boolean> {
  const { data, error } = await supabase.rpc("platform_admin_mfa_locked");
  return Boolean(error) || data === true;
}

/**
 * Review M2: a wrong code counts against the login (the app's own count, beside the Auth hook's).
 * The fifth in 15 minutes locks it, signs the login out everywhere and emails the owner admins.
 */
async function wrongCode(supabase: Supabase): Promise<FormState> {
  const { data } = await supabase.rpc("platform_admin_mfa_failed");
  if (data === true) {
    await supabase.auth.signOut({ scope: "global" });
    after(() => sendMfaLockNotices());
    return { ok: false, formError: LOCKED };
  }
  return { ok: false, formError: BAD_CODE };
}

export interface TotpEnrolment {
  factorId: string;
  qrCode: string;
  secret: string;
}

/** Starts setting up an authenticator app (a session with no verified factor only). */
export async function startTotpEnrolAction(): Promise<TotpEnrolment | { error: string }> {
  if (!(await codeStepAllowed())) return { error: NO_MATCH };
  const supabase = await createServerSupabase();
  const factors = await supabase.auth.mfa.listFactors();
  if (factors.error) return { error: ADMIN_SOMETHING_WRONG };
  if ((factors.data.totp ?? []).some((f) => f.status === "verified")) {
    return { error: "This login already has an authenticator app. Use its code to sign in." };
  }
  // A set-up started earlier and never finished is replaced.
  for (const f of factors.data.all ?? []) {
    if (f.factor_type === "totp" && f.status !== "verified") {
      await supabase.auth.mfa.unenroll({ factorId: f.id });
    }
  }
  const { data, error } = await supabase.auth.mfa.enroll({
    factorType: "totp",
    friendlyName: "Metalira admin portal",
    issuer: "Metalira admin",
  });
  if (error || !data) {
    console.error("admin.totp_enrol_failed:", errorSummary(error));
    return { error: ADMIN_SOMETHING_WRONG };
  }
  return { factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret };
}

export async function verifyTotpEnrolAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const parsed = adminTotpEnrolSchema.safeParse(formFields(formData));
  if (!parsed.success) return invalid(parsed.error);
  if (!(await codeStepAllowed())) return { ok: false, formError: NO_MATCH };
  const supabase = await createServerSupabase();
  if (await codeLocked(supabase)) return { ok: false, formError: LOCKED };
  const { error } = await supabase.auth.mfa.challengeAndVerify({
    factorId: parsed.data.factorId,
    code: parsed.data.code,
  });
  if (error) return wrongCode(supabase);
  await supabase.rpc("platform_admin_mfa_passed");
  return afterCode();
}

export async function verifyTotpAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const parsed = adminTotpCodeSchema.safeParse(formFields(formData));
  if (!parsed.success) return invalid(parsed.error);
  if (!(await codeStepAllowed())) return { ok: false, formError: NO_MATCH };
  const supabase = await createServerSupabase();
  if (await codeLocked(supabase)) return { ok: false, formError: LOCKED };
  const factors = await supabase.auth.mfa.listFactors();
  // Slice 2.6a: a spare phone app added in the manager app answers here too. One typed code, one count.
  const devices = (factors.data?.totp ?? []).filter((f) => f.status === "verified");
  if (devices.length === 0) redirect(ADMIN_PATHS.enroll);
  let right = false;
  for (const device of devices) {
    const { error } = await supabase.auth.mfa.challengeAndVerify({
      factorId: device.id,
      code: parsed.data.code,
    });
    right = !error;
    if (right) break;
  }
  if (!right) return wrongCode(supabase);
  await supabase.rpc("platform_admin_mfa_passed");
  return afterCode();
}

export async function adminSignOutAction(): Promise<void> {
  const supabase = await createServerSupabase();
  await supabase.auth.signOut({ scope: "local" });
  redirect(ADMIN_PATHS.signIn);
}

// ---------------------------------------------------------------------------------------------
// The admin team
// ---------------------------------------------------------------------------------------------

type ChangeResult = {
  status?: string;
  invite_id?: string | null;
  kind?: string;
  target_user_id?: string | null;
} | null;

function changeMessage(result: ChangeResult, applied: string, emailed: boolean | null): string {
  if (result?.status === "pending") {
    return "Waiting for a second admin to confirm. It applies once they do.";
  }
  if (emailed === false) return `${applied} The invite email didn't go: press Resend.`;
  return applied;
}

export async function addAdminAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("manage_admins");
  const parsed = adminAddSchema.safeParse(formFields(formData));
  if (!parsed.success)
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the form." };
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_add", {
    p_email: parsed.data.email,
    p_role: parsed.data.role,
  });
  if (error) return { ok: false, message: adminRefusalMessage(error.code) };
  const result = data as ChangeResult;
  const emailed = result?.invite_id ? await issueAdminInvite(result.invite_id) : null;
  return {
    ok: true,
    message: changeMessage(result, "Invite sent. It works for 7 days.", emailed),
  };
}

export async function changeAdminRoleAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("manage_admins");
  const parsed = adminChangeRoleSchema.safeParse(formFields(formData));
  if (!parsed.success) return { ok: false, message: adminRefusalMessage("MLPA7") };
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_change_role", {
    p_user_id: parsed.data.userId,
    p_role: parsed.data.role,
  });
  if (error) return { ok: false, message: adminRefusalMessage(error.code) };
  return { ok: true, message: changeMessage(data as ChangeResult, "Role changed.", null) };
}

export async function removeAdminAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("manage_admins");
  const parsed = adminRemoveSchema.safeParse(formFields(formData));
  if (!parsed.success) return { ok: false, message: adminRefusalMessage("MLPA6") };
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_remove", {
    p_user_id: parsed.data.userId,
  });
  if (error) return { ok: false, message: adminRefusalMessage(error.code) };
  // Review L3: a removed admin's authenticator goes with the role.
  if ((data as ChangeResult)?.status === "applied") {
    await resetAdminFactors(parsed.data.userId, "removed from the admin portal");
  }
  return { ok: true, message: changeMessage(data as ChangeResult, "Admin removed.", null) };
}

export async function confirmAdminRequestAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("confirm");
  const parsed = adminRequestSchema.safeParse(formFields(formData));
  if (!parsed.success) return { ok: false, message: adminRefusalMessage("MLPA9") };
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_confirm", {
    p_request_id: parsed.data.requestId,
  });
  if (error) return { ok: false, message: adminRefusalMessage(error.code) };
  const result = data as ChangeResult;
  if (result?.kind === "remove" && result.target_user_id) {
    await resetAdminFactors(result.target_user_id, "removed from the admin portal");
  }
  const inviteId = result?.invite_id;
  if (inviteId) {
    const emailed = await issueAdminInvite(inviteId);
    return {
      ok: true,
      message: emailed
        ? "Confirmed. The invite is sent and works for 7 days."
        : "Confirmed. The invite email didn't go: an owner can press Resend.",
    };
  }
  return { ok: true, message: "Confirmed. The change is applied." };
}

export async function cancelAdminRequestAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("confirm");
  const parsed = adminRequestSchema.safeParse(formFields(formData));
  if (!parsed.success) return { ok: false, message: adminRefusalMessage("MLPA9") };
  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc("platform_admin_cancel", {
    p_request_id: parsed.data.requestId,
  });
  if (error) return { ok: false, message: adminRefusalMessage(error.code) };
  return { ok: true, message: "The request is closed. Nothing changed." };
}

export async function resendAdminInviteAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("manage_admins");
  const parsed = adminInviteIdSchema.safeParse(formFields(formData));
  if (!parsed.success) return { ok: false, message: adminRefusalMessage("MLPAF") };
  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc("platform_admin_invite_resend", {
    p_invite_id: parsed.data.inviteId,
  });
  if (error) return { ok: false, message: adminRefusalMessage(error.code) };
  const emailed = await issueAdminInvite(parsed.data.inviteId);
  return emailed
    ? { ok: true, message: "A new link is sent. The old one no longer works." }
    : {
        ok: false,
        message: "The old link is stopped, but the new email didn't go. Try Resend again.",
      };
}

export async function cancelAdminInviteAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("manage_admins");
  const parsed = adminInviteIdSchema.safeParse(formFields(formData));
  if (!parsed.success) return { ok: false, message: adminRefusalMessage("MLPAF") };
  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc("platform_admin_invite_cancel", {
    p_invite_id: parsed.data.inviteId,
  });
  if (error) return { ok: false, message: adminRefusalMessage(error.code) };
  return { ok: true, message: "Invite cancelled. Its link no longer works." };
}
