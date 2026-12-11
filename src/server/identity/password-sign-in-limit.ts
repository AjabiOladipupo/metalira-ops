import "server-only";

import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { formatDateTime } from "@/lib/dates";
import { errorSummary } from "@/lib/observability/scrub";
import { sendSignInLockedEmail } from "@/server/email/sign-in-locked";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

import { clientIp } from "./worker-sign-in";

/**
 * Slice 9.0 (security review M2): the app's own limit on manager password sign-in. Supabase Auth
 * counts requests from the server's address, not the visitor's, so the app counts attempts in
 * private.password_sign_in_attempts: 10 failures for one email address in 15 minutes lock that
 * address for 15 minutes, and 30 from one visitor address (x-real-ip only, never
 * x-forwarded-for) in 15 minutes refuse that visitor. Each attempt is reserved before the password
 * is checked (re-review M-1); only failures stay counted, and a success clears the email's count.
 * Keys are hashes. Every check fails closed. Each lock is audited in every company of the login;
 * owners are emailed at most once a login in 24 hours and 5 times a company a day (re-review L-1).
 */

export const PASSWORD_EMAIL_FAILURES = 10;
export const PASSWORD_IP_FAILURES = 30;
export const PASSWORD_WINDOW_MINUTES = 15;

type Admin = SupabaseClient<Database>;

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** The key for a typed address (the database checks a lock's key against it the same way). */
export function passwordEmailKey(email: string): string {
  return `email:${sha256Hex(`password-sign-in:email:${email.trim().toLowerCase()}`)}`;
}

export function passwordIpKey(address: string): string {
  return `ip:${sha256Hex(`password-sign-in:ip:${address}`)}`;
}

/**
 * The visitor's address to count against: x-real-ip, which the platform sets. On Vercel a missing
 * one is refused (null); off Vercel (local and CI runs, where nothing sets it) every visitor is
 * the same machine, so one "local" bucket is fair (as 8.5's limitAddress).
 */
export function passwordLimitAddress(headers: { get(name: string): string | null }): string | null {
  const ip = clientIp(headers);
  if (ip) return ip;
  return process.env.VERCEL ? null : "local";
}

export interface PasswordLimitDeps {
  admin: Admin;
}

/**
 * Starts one password sign-in (re-review M-1): the database, with both keys locked, refuses when
 * the email is locked or either key already has its cap of attempts (pending ones included, so
 * attempts sent in parallel can't all get through while the password is checked), else reserves
 * one attempt under each key. Returns the attempt's id, or null to refuse (any error refuses).
 */
export async function beginPasswordSignIn(
  email: string,
  address: string | null,
  deps?: Partial<PasswordLimitDeps>,
): Promise<string | null> {
  if (!address) return null;
  try {
    const admin = deps?.admin ?? createAdminSupabase();
    const { data, error } = await admin.rpc("password_sign_in_begin", {
      p_email_key: passwordEmailKey(email),
      p_ip_key: passwordIpKey(address),
    });
    if (error) throw new Error(error.code);
    return typeof data === "string" && data.length > 0 ? data : null;
  } catch (error) {
    console.error("identity.password_limit_failed:", errorSummary(error));
    return null;
  }
}

/**
 * The attempt failed: it stays counted. Returns the new lock's id when this failure started a lock
 * (once per lock), else null.
 */
export async function recordPasswordFailure(
  attemptId: string,
  deps?: Partial<PasswordLimitDeps>,
): Promise<string | null> {
  try {
    const admin = deps?.admin ?? createAdminSupabase();
    const { data, error } = await admin.rpc("password_sign_in_failed", {
      p_attempt_id: attemptId,
    });
    if (error) throw new Error(error.code);
    return typeof data === "string" && data.length > 0 ? data : null;
  } catch (error) {
    console.error("identity.password_failure_count_failed:", errorSummary(error));
    return null;
  }
}

/**
 * The attempt succeeded: the email's count is cleared, and this attempt's own address row goes.
 * Best effort: a stale count only shortens a guesser's run.
 */
export async function clearPasswordFailures(
  attemptId: string,
  deps?: Partial<PasswordLimitDeps>,
): Promise<void> {
  try {
    const admin = deps?.admin ?? createAdminSupabase();
    const { error } = await admin.rpc("password_sign_in_succeeded", { p_attempt_id: attemptId });
    if (error) throw new Error(error.code);
  } catch (error) {
    console.error("identity.password_failure_clear_failed:", errorSummary(error));
  }
}

export interface LockNoticeDeps extends PasswordLimitDeps {
  send: typeof sendSignInLockedEmail;
}

/**
 * For a new lock: the database writes an audit row in each of the login's companies and names
 * their owners; each owner with a confirmed address gets one email per company. Returns how many
 * went. Never throws (it runs after the response).
 */
export async function notifyPasswordLock(
  lockId: string,
  email: string,
  deps?: Partial<LockNoticeDeps>,
): Promise<number> {
  try {
    const admin = deps?.admin ?? createAdminSupabase();
    const send = deps?.send ?? sendSignInLockedEmail;
    const { data, error } = await admin.rpc("password_sign_in_lock_notice", {
      p_lock_id: lockId,
      p_email: email,
    });
    if (error) throw new Error(error.code);
    let sent = 0;
    for (const row of data ?? []) {
      try {
        const { data: user } = await admin.auth.admin.getUserById(row.owner_user_id);
        const to = user.user?.email;
        if (!to || !user.user?.email_confirmed_at) continue;
        await send({
          to,
          lockId,
          organisationId: row.organisation_id,
          recipientId: row.owner_user_id,
          organisationName: row.organisation_name,
          failures: PASSWORD_EMAIL_FAILURES,
          minutes: PASSWORD_WINDOW_MINUTES,
          until: formatDateTime(row.locked_until),
        });
        sent += 1;
      } catch (sendError) {
        console.error("identity.password_lock_email_failed:", errorSummary(sendError));
      }
    }
    return sent;
  } catch (error) {
    console.error("identity.password_lock_notice_failed:", errorSummary(error));
    return 0;
  }
}
