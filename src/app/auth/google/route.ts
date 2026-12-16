import { NextResponse, type NextRequest } from "next/server";

import { isGoogleIntent } from "@/lib/auth/google";
import { SIGN_IN_PATH, SIGN_UP_PATH, safeNextPath } from "@/lib/auth/routes";
import { GOOGLE_TEST_COOKIE, googleEnabled, googleStartAllowed } from "@/server/identity/google";
import {
  GOOGLE_FLOW_COOKIE,
  googleAuthorizeUrl,
  googleFlowCookieOptions,
  googleOAuthClient,
  googleRedirectUri,
  newGoogleFlow,
  sealGoogleFlow,
} from "@/server/identity/google-oauth";

/**
 * Slice GS.1, own Google step since GS.2: starts "Continue with Google" (sign-in, sign-up and the
 * team invite page). Makes a fresh state, raw nonce and PKCE verifier, keeps them in one sealed,
 * httpOnly, path-scoped cookie for 10 minutes, and sends the browser straight to Google's own
 * sign-in page, which comes back to /auth/google/callback on this domain (so Google names our
 * domain, not the Supabase project). Refused while the server-only switch or the OAuth client is
 * missing, and capped per visitor address. Workers (/m) and the admin portal never link here.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const intent = params.get("intent");
  const back = intent === "sign-up" ? SIGN_UP_PATH : SIGN_IN_PATH;
  const refuse = (error: string) =>
    NextResponse.redirect(new URL(`${back}?error=${error}`, request.nextUrl), 303);

  if (!googleEnabled(request.cookies.get(GOOGLE_TEST_COOKIE)?.value) || !isGoogleIntent(intent))
    return refuse("google_off");
  const client = googleOAuthClient();
  const redirectUri = googleRedirectUri(request.nextUrl.origin);
  if (!client || !redirectUri) return refuse("google_off");
  if (!(await googleStartAllowed(request.headers))) return refuse("google_busy");

  let sealed: string;
  let location: string;
  try {
    const flow = newGoogleFlow(safeNextPath(params.get("next")), intent);
    sealed = sealGoogleFlow(flow);
    location = googleAuthorizeUrl(flow, client.clientId, redirectUri);
  } catch {
    return refuse("google_failed");
  }
  const response = NextResponse.redirect(location, 303);
  response.cookies.set(GOOGLE_FLOW_COOKIE, sealed, googleFlowCookieOptions(redirectUri));
  response.headers.set("cache-control", "no-store");
  return response;
}
