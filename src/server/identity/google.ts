import "server-only";

import { createHash } from "node:crypto";

import type { SupabaseClient, User } from "@supabase/supabase-js";

import { passwordTrusted, PASSWORD_SET_AT_KEY, signedInWithGoogle } from "@/lib/auth/amr";
import {
  googleIdentitiesOf,
  googleLanding,
  sameEmail,
  googleSignInEnabled,
  teamJoinPath,
  type GoogleLanding,
} from "@/lib/auth/google";
import { isWorkerAppMetadata } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { createServerSupabase } from "@/lib/supabase/server";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

import { lookupTeamInvite } from "./team-invite-lookup";
import { googleOAuthClient } from "./google-oauth";
import { clientIp } from "./worker-sign-in";

/**
 * Slice GS.1: Sign in with Google, server side (docs/GOOGLE_SIGN_IN.md). The pure decisions are
 * in src/lib/auth/google.ts; the database's private.google_session_trusted is the boundary.
 */

type Client = SupabaseClient<Database>;

/** The cookie that turns the button on for one browser in the end-to-end build only. */
export const GOOGLE_TEST_COOKIE = "ml_google_test";

/**
 * The end-to-end build sets GOOGLE_SIGN_IN_TEST=1 (playwright.config.ts): a browser carrying the
 * test cookie then sees the switch as on, so one spec checks the button while the others see it
 * off. Only on CI (CI=true) and never on Vercel, as the maintenance page's test scope.
 */
export function googleTestScope(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GOOGLE_SIGN_IN_TEST === "1" && env.CI === "true" && !env.VERCEL;
}

/**
 * The server-only switch (GOOGLE_SIGN_IN_ENABLED, exactly "true"; never NEXT_PUBLIC_) with the
 * server-only OAuth client set (slice GS.2: its ID and secret, read in google-oauth.ts,
 * so a deployment before the owner adds them hides the button instead of breaking), or the
 * end-to-end test cookie inside the test scope.
 */
export function googleEnabled(
  testCookie?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (googleSignInEnabled(env.GOOGLE_SIGN_IN_ENABLED) && googleOAuthClient(env) !== null) {
    return true;
  }
  return testCookie === "on" && googleTestScope(env);
}

/**
 * A cap on starting the Google flow from one visitor address: 20 an hour, counted with the email
 * links' own counter (private.email_link_sends, an `ip:` key, so the cap is 20) under its own
 * hashed key. Without x-real-ip (local runs; Vercel always sets it) nothing is counted. Fails
 * closed. Google and Supabase Auth have their own limits too; this only keeps one address from
 * filling Supabase's sign-in limit for everyone.
 */
export async function googleStartAllowed(headers: { get(name: string): string | null }) {
  const ip = clientIp(headers);
  if (!ip) return true;
  const key = `ip:${createHash("sha256").update(`google-start:${ip}`).digest("hex")}`;
  try {
    const { data, error } = await createAdminSupabase().rpc("email_link_allowed", {
      p_keys: [key],
    });
    if (error) throw new Error(error.code);
    return data === true;
  } catch (error) {
    console.error("identity.google_start_limit_failed:", errorSummary(error));
    return false;
  }
}

/** Whether the token of `supabase`'s session is a Google sign-in (checked by getClaims). */
export async function sessionFromGoogle(supabase: Client): Promise<boolean> {
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data?.claims) return false;
  return signedInWithGoogle((data.claims as { amr?: unknown }).amr);
}

/** True when the login has a password the app trusts (chosen after confirming the address). */
export function hasTrustedPassword(user: Pick<User, "app_metadata" | "email_confirmed_at">) {
  return passwordTrusted(user.app_metadata?.[PASSWORD_SET_AT_KEY], user.email_confirmed_at);
}

/**
 * The plain refusal for the four steps that need a password typed in the last 5 minutes (FP.3
 * solo bank change, MC.3 self-link, 9.2 closure, 9.5 solo verification) when the login has no
 * password yet: a Google sign-in never counts there (owner decision 2).
 */
export const SET_PASSWORD_FIRST =
  "You sign in with Google and haven't set a password yet. This step needs your password, so set a password in Settings > Your account first, then come back.";

/**
 * For the four password steps: SET_PASSWORD_FIRST when the signed-in login has no trusted
 * password, else null (also null when the user can't be read: the password check then refuses).
 */
export async function passwordMissingForSession(): Promise<string | null> {
  return passwordMissingMessage(await createServerSupabase());
}

/** SET_PASSWORD_FIRST when the signed-in login has no trusted password, else null. */
export async function passwordMissingMessage(supabase: Client): Promise<string | null> {
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;
  return hasTrustedPassword(data.user) ? null : SET_PASSWORD_FIRST;
}

/**
 * Supabase copies Google's profile (name, address, photo link) into user_metadata. The app keeps
 * the name only (profiles.full_name, set when the login is made); the photo link is cleared here so
 * it isn't carried in the session token. Supabase's own auth.identities keeps Google's copy, which
 * the app never reads. Best effort.
 */
async function dropGooglePhoto(supabase: Client, user: User): Promise<void> {
  const meta = user.user_metadata ?? {};
  if (!("avatar_url" in meta) && !("picture" in meta)) return;
  const { error } = await supabase.auth.updateUser({ data: { avatar_url: null, picture: null } });
  if (error) console.error("identity.google_photo_clear_failed:", error.code ?? "unknown");
}

/** The invite behind a team invite path, when it is still pending. */
async function pendingInviteFor(next: string): Promise<{ email: string } | null> {
  if (!teamJoinPath(next)) return null;
  const token = next.split(/[?#]/)[0]?.slice("/join/".length) ?? "";
  const invite = await lookupTeamInvite(token);
  return invite.state === "pending" ? { email: invite.email } : null;
}

/**
 * The end of a Google sign-in (or a Google link from Settings), after the code was exchanged and
 * the ban check passed (finish-sign-in.ts). Applies googleLanding; on a refusal the Google session
 * is signed out here (and a Google identity with another address is unlinked first, while the
 * session can still do it). No membership is ever made here: an invite is accepted on its page,
 * a new company is named on /create-company.
 */
export async function finishGoogleSignIn(
  supabase: Client,
  user: User,
  next: string,
): Promise<GoogleLanding> {
  const roles = await supabase.from("memberships").select("role").eq("user_id", user.id);
  const landing = googleLanding({
    next,
    isWorkerLogin: isWorkerAppMetadata(user.app_metadata),
    userEmail: user.email ?? "",
    emailConfirmed: Boolean(user.email_confirmed_at),
    googles: googleIdentitiesOf(user.identities),
    invite: await pendingInviteFor(next),
    // A failed read counts as an unknown role: the user lands on `next`, never on company setup,
    // and the app checks again next to the data.
    roles: roles.error ? ["unknown"] : (roles.data ?? []).map((row) => row.role),
  });
  if (landing.type === "refuse") {
    if (landing.dropGoogleIdentity) {
      // Every Google identity with another address, while another way in stays (Supabase refuses
      // to unlink a login's last identity).
      let left = (user.identities ?? []).length;
      for (const identity of user.identities ?? []) {
        const email = identity.identity_data?.email;
        if (
          identity.provider !== "google" ||
          sameEmail(typeof email === "string" ? email : "", user.email)
        ) {
          continue;
        }
        if (left <= 1) break;
        const { error } = await supabase.auth.unlinkIdentity(identity);
        if (error) console.error("identity.google_unlink_failed:", error.code ?? "unknown");
        else left -= 1;
      }
    }
    await supabase.auth.signOut({ scope: "local" });
    return landing;
  }
  await dropGooglePhoto(supabase, user);
  return landing;
}
