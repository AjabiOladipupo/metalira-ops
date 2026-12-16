import { NextResponse, type NextRequest } from "next/server";

import { SIGN_IN_PATH, SIGN_UP_PATH } from "@/lib/auth/routes";
import { finishGoogleIdToken } from "@/server/identity/finish-sign-in";
import { GOOGLE_TEST_COOKIE, googleEnabled } from "@/server/identity/google";
import {
  GOOGLE_FLOW_COOKIE,
  exchangeGoogleCode,
  googleFlowCookieOptions,
  googleOAuthClient,
  googleRedirectUri,
  googleStateMatches,
  openGoogleFlow,
} from "@/server/identity/google-oauth";

/**
 * Slice GS.2: Google comes back here, on our own domain. The sealed flow cookie set by
 * /auth/google must be present, unexpired and hold the same `state` (constant-time), so a code
 * started in another browser (login CSRF) or replayed later is refused; the cookie is cleared
 * whatever happens. The code is swapped for Google's ID token on the server (client secret and
 * PKCE verifier), and Supabase Auth checks the token (signature, audience, the nonce against the
 * flow's raw nonce) in signInWithIdToken, which sets the session cookies. Then GS.1's landing
 * applies unchanged (finishGoogleIdToken). Never logs a code, token or address.
 */
export async function GET(request: NextRequest) {
  const url = request.nextUrl;
  const params = url.searchParams;
  const flow = openGoogleFlow(request.cookies.get(GOOGLE_FLOW_COOKIE)?.value);
  const back = flow?.intent === "sign-up" ? SIGN_UP_PATH : SIGN_IN_PATH;
  const redirectUri = googleRedirectUri(url.origin);

  const clear = (response: NextResponse) => {
    response.cookies.set(GOOGLE_FLOW_COOKIE, "", {
      ...googleFlowCookieOptions(redirectUri ?? url.origin, 0),
      expires: new Date(0),
    });
    response.headers.set("cache-control", "no-store");
    return response;
  };
  const refuse = (error: string) =>
    clear(NextResponse.redirect(new URL(`${back}?error=${error}`, url), 303));

  if (!flow || !googleStateMatches(flow, params.get("state"))) return refuse("google_failed");
  if (params.has("error")) {
    return refuse(params.get("error") === "access_denied" ? "google_cancelled" : "google_failed");
  }
  if (!googleEnabled(request.cookies.get(GOOGLE_TEST_COOKIE)?.value)) return refuse("google_off");
  const client = googleOAuthClient();
  const code = params.get("code");
  if (!client || !redirectUri) return refuse("google_off");
  if (!code || code.length > 2048) return refuse("google_failed");

  const tokens = await exchangeGoogleCode({
    code,
    verifier: flow.verifier,
    redirectUri,
    client,
  });
  if (!tokens) return refuse("google_failed");

  const response = await finishGoogleIdToken(
    request,
    async (supabase) => {
      try {
        const { error } = await supabase.auth.signInWithIdToken({
          provider: "google",
          token: tokens.idToken,
          // The raw nonce: Supabase hashes it (SHA-256, hex) and compares it with the token's.
          nonce: flow.nonce,
          ...(tokens.accessToken ? { access_token: tokens.accessToken } : {}),
        });
        if (error) console.error("identity.google_id_token_refused:", error.code ?? "unknown");
        return !error;
      } catch {
        return false;
      }
    },
    flow.next,
    `${back}?error=google_failed`,
  );
  return clear(response);
}
