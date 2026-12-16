import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  invitePasswordStep,
  PASSWORD_SET_AT_KEY,
  signedInWithGoogle,
  signedInWithEmailLink,
  type InvitePasswordStep,
} from "@/lib/auth/amr";
import { googleIdentitiesOf, googleIdentitiesUsable } from "@/lib/auth/google";
import { SET_PASSWORD_PATH, safeNextPath } from "@/lib/auth/routes";
import { createServerSupabase } from "@/lib/supabase/server";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

import { appOrigin } from "./origin";

/**
 * Passwords chosen after an email link (slice 1.13). A password counts only once it was chosen
 * after the address was confirmed, from an email-link session: app_metadata.password_set_at,
 * written here with the secret key (accounts confirmed before the 1.13 migration were
 * backfilled). The join page, the set-password page and password sign-in all apply that rule,
 * and accept_membership_invite applies it in the database.
 */

type Client = SupabaseClient<Database>;

/**
 * The join page's password step for the signed-in user. Verified with getUser. Slice GS.1: a
 * Google session whose verified Google address is the login's own accepts with no password (the
 * database's MLPW1 check agrees: private.google_session_trusted).
 */
export async function invitePasswordStepFor(supabase: Client): Promise<InvitePasswordStep> {
  const [claims, { data }] = await Promise.all([
    supabase.auth.getClaims(),
    supabase.auth.getUser(),
  ]);
  const amr = (claims.data?.claims as { amr?: unknown } | undefined)?.amr;
  const user = data.user;
  const fromGoogle =
    user !== null &&
    signedInWithGoogle(amr) &&
    googleIdentitiesUsable(googleIdentitiesOf(user.identities), {
      email: user.email,
      emailConfirmed: Boolean(user.email_confirmed_at),
    });
  return invitePasswordStep({
    fromEmailLink: !claims.error && signedInWithEmailLink(amr),
    confirmedAt: user?.email_confirmed_at ?? null,
    passwordSetAt: user?.app_metadata?.[PASSWORD_SET_AT_KEY],
    fromGoogle,
  });
}

/** Records that `userId` chose their password from an email-link session. */
export async function markPasswordChosen(userId: string): Promise<void> {
  const { error } = await createAdminSupabase().auth.admin.updateUserById(userId, {
    app_metadata: { [PASSWORD_SET_AT_KEY]: new Date().toISOString() },
  });
  if (error) throw new Error(`Could not record the new password: ${error.code ?? error.name}`);
}

/**
 * Ends the user's other sessions two ways: public.end_other_sessions deletes them from
 * auth.sessions, and Supabase's own sign-out of other sessions revokes their refresh tokens. An
 * access token already issued lasts at most jwt_expiry (15 minutes). Throws when both fail, so
 * the password is never recorded as trusted while another session may survive. Error codes only.
 */
export async function endOtherSessions(supabase: Client): Promise<void> {
  const { error: rpcError } = await supabase.rpc("end_other_sessions");
  if (rpcError) console.error("identity.end_other_sessions_failed:", rpcError.code);
  const { error: signOutError } = await supabase.auth.signOut({ scope: "others" });
  if (signOutError) {
    console.error("identity.sign_out_others_failed:", signOutError.code ?? "unknown");
  }
  if (rpcError && signOutError) throw new Error("Could not end the account's other sessions");
}

/**
 * Sets the signed-in user's password from an email-link session, ends their other sessions, and
 * only then records the password as trusted and refreshes this session (so its token carries
 * password_set_at). Returns a field error to show, or null when it worked; throws on failure.
 */
export async function chooseOwnPassword(
  supabase: Client,
  userId: string,
  password: string,
): Promise<string | null> {
  const { error } = await supabase.auth.updateUser({ password });
  if (error) {
    // The account's current password may be one somebody else chose: never keep it.
    if (error.code === "same_password") return "Choose a different password.";
    if (error.code === "weak_password") {
      return "Choose a stronger password with letters and numbers.";
    }
    throw new Error(`Could not set the password: ${error.code ?? "unknown"}`);
  }
  await endOtherSessions(supabase);
  await markPasswordChosen(userId);
  const refreshed = await supabase.auth.refreshSession();
  if (refreshed.error) {
    console.error("identity.refresh_after_password_failed:", refreshed.error.code ?? "unknown");
  }
  return null;
}

/** The link an email for choosing a password lands on, back through /auth/callback. */
export async function setPasswordLinkTarget(next: string): Promise<string> {
  const target = `${SET_PASSWORD_PATH}?next=${encodeURIComponent(safeNextPath(next))}`;
  return `${await appOrigin()}/auth/callback?next=${encodeURIComponent(target)}`;
}

/** Emails `email` a sign-in link that lands on the set-password page. Never throws. */
export async function sendSetPasswordLink(email: string, next: string): Promise<void> {
  try {
    const supabase = await createServerSupabase();
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { shouldCreateUser: false, emailRedirectTo: await setPasswordLinkTarget(next) },
    });
    if (error) console.error("identity.set_password_link_failed:", error.code ?? "unknown");
  } catch (error) {
    console.error(
      "identity.set_password_link_failed:",
      error instanceof Error ? error.name : "unknown",
    );
  }
}
