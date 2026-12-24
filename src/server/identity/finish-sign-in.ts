import "server-only";

import { after, NextResponse, type NextRequest } from "next/server";

import { ACCOUNT_CLOSED_ERROR } from "@/lib/auth/account-closed";
import { signedInWithGoogle } from "@/lib/auth/amr";
import { ACCOUNT_PATH } from "@/lib/auth/google";
import { SIGN_IN_PATH, emailLinkNextPath } from "@/lib/auth/routes";
import { twoStepHref } from "@/lib/auth/two-step";
import { createServerSupabase } from "@/lib/supabase/server";

import { finishGoogleSignIn } from "./google";
import { notifyGoogleLinked } from "./google-notices";
import { loginBlocked } from "./login-blocked";
import { ensureOrganisationForNewUser } from "./sign-up";
import { twoStepAfterSignIn } from "./two-step";
import { sendOwnerWelcome } from "./welcome";

type Supabase = Awaited<ReturnType<typeof createServerSupabase>>;

/**
 * Shared end of /auth/callback and /auth/confirm: `establish` turns the link's code or token
 * into a session (setting the auth cookies), then the owner's pending organisation is created
 * and the user lands on `next` (see emailLinkNextPath). Any failure goes back to sign-in with a
 * generic message.
 */
export async function finishEmailLink(
  request: NextRequest,
  establish: (supabase: Supabase) => Promise<boolean>,
): Promise<NextResponse> {
  const url = request.nextUrl;
  const failed = NextResponse.redirect(new URL(`${SIGN_IN_PATH}?error=link`, url));
  if (url.searchParams.has("error") || url.searchParams.has("error_code")) {
    // Slice GS.1: a Google link from Settings > Your account that Supabase refused (for example the
    // Google account is already another login's) goes back there; the session is unchanged.
    if (emailLinkNextPath(url.searchParams) === ACCOUNT_PATH) {
      return NextResponse.redirect(new URL(`${ACCOUNT_PATH}?google=failed`, url));
    }
    return failed;
  }
  return finishSession(url, establish, {
    next: emailLinkNextPath(url.searchParams),
    failedPath: `${SIGN_IN_PATH}?error=link`,
    googleOnly: false,
  });
}

/**
 * Slice GS.2: the end of our own Google step (/auth/google/callback). `establish` hands Google's
 * ID token to Supabase Auth (signInWithIdToken), which sets the auth cookies; then exactly GS.1's
 * Google landing applies (finishGoogleSignIn). A session that isn't a Google one is signed out.
 */
export async function finishGoogleIdToken(
  request: NextRequest,
  establish: (supabase: Supabase) => Promise<boolean>,
  next: string,
  failedPath: string,
): Promise<NextResponse> {
  return finishSession(request.nextUrl, establish, { next, failedPath, googleOnly: true });
}

async function finishSession(
  url: URL,
  establish: (supabase: Supabase) => Promise<boolean>,
  options: { next: string; failedPath: string; googleOnly: boolean },
): Promise<NextResponse> {
  const failed = NextResponse.redirect(new URL(options.failedPath, url));

  let supabase: Supabase;
  try {
    supabase = await createServerSupabase();
  } catch {
    return failed;
  }

  if (!(await establish(supabase))) return failed;

  const { data } = await supabase.auth.getUser();
  if (!data.user) return failed;
  const user = data.user;

  // Slice AP.3: nobody in a company Metalira banned signs in, by link either.
  if (await loginBlocked(supabase)) {
    await supabase.auth.signOut({ scope: "local" });
    return NextResponse.redirect(new URL(`${SIGN_IN_PATH}?error=${ACCOUNT_CLOSED_ERROR}`, url));
  }

  // Slice 2.6a: the two-step code first, when this login owes one; the code page then does the rest. A Google
  // session that doesn't count owes nothing here and is refused below, as before.
  if ((await twoStepAfterSignIn(supabase)) !== "none") {
    return NextResponse.redirect(new URL(twoStepHref(options.next), url));
  }

  // Slice GS.1: a Google session lands by googleLanding (verified own address, the invite's
  // address, no company yet: name it on /create-company). ensureOrganisationForNewUser needs a
  // trusted password, so it never runs for a Google-only login.
  const claims = await supabase.auth.getClaims();
  if (signedInWithGoogle((claims.data?.claims as { amr?: unknown } | undefined)?.amr)) {
    const landing = await finishGoogleSignIn(supabase, user, options.next);
    // Review M1: the owners hear when a Google account is first linked to a manager login. A
    // courtesy only: the database decides whether a Google session counts, whatever this does.
    if (landing.type === "redirect") after(() => notifyGoogleLinked(user).then(() => undefined));
    return NextResponse.redirect(new URL(landing.path, url));
  }
  if (options.googleOnly) {
    await supabase.auth.signOut({ scope: "local" });
    return failed;
  }

  try {
    const created = await ensureOrganisationForNewUser(supabase, user);
    if (created) {
      after(() => sendOwnerWelcome(user, created, user.user_metadata?.full_name));
    }
  } catch {
    // Signed in but the organisation could not be created: the app shows the no-access page,
    // and the next password sign-in tries again.
  }

  return NextResponse.redirect(new URL(options.next, url));
}
