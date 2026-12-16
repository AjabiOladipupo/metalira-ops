import { NextResponse, type NextRequest } from "next/server";

import { isGoogleIntent } from "@/lib/auth/google";
import { SIGN_IN_PATH, SIGN_UP_PATH, safeNextPath } from "@/lib/auth/routes";
import { createServerSupabase } from "@/lib/supabase/server";
import { GOOGLE_TEST_COOKIE, googleEnabled, googleStartAllowed } from "@/server/identity/google";
import { configuredAppOrigin } from "@/server/identity/origin";

/**
 * Slice GS.1: starts "Continue with Google" (sign-in, sign-up and the team invite page). Asks
 * Supabase Auth for Google's authorisation URL with PKCE (the code verifier goes into this
 * browser's cookies) and sends the browser there; Google comes back through Supabase to
 * /auth/callback with `next`. Refused while the server-only switch is off, and capped per visitor
 * address. Workers (/m) and the admin portal never link here.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const intent = params.get("intent");
  const back = intent === "sign-up" ? SIGN_UP_PATH : SIGN_IN_PATH;
  const refuse = (error: string) =>
    NextResponse.redirect(new URL(`${back}?error=${error}`, request.nextUrl), 303);

  if (!googleEnabled(request.cookies.get(GOOGLE_TEST_COOKIE)?.value) || !isGoogleIntent(intent))
    return refuse("google_off");
  if (!(await googleStartAllowed(request.headers))) return refuse("google_busy");

  const next = safeNextPath(params.get("next"));
  let url: string | null = null;
  try {
    const supabase = await createServerSupabase();
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        // Back to this same site, so the PKCE cookie set here is there to read. Supabase Auth only
        // redirects to its allow list (else its Site URL), so a forged Host can't send it away.
        redirectTo: `${configuredAppOrigin() ?? request.nextUrl.origin}/auth/callback?next=${encodeURIComponent(next)}`,
        // Supabase asks Google for openid, email and profile only; nothing more is requested.
        queryParams: { prompt: "select_account" },
        skipBrowserRedirect: true,
      },
    });
    if (!error) url = data.url;
  } catch {
    url = null;
  }
  if (!url) return refuse("google_failed");
  return NextResponse.redirect(url, 303);
}
