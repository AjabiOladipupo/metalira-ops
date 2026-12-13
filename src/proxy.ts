import { NextResponse, type NextRequest } from "next/server";

import { proxyDecision } from "@/lib/auth/routes";
import { isMaintenancePath, MAINTENANCE_PATH, readMaintenance } from "@/lib/maintenance";
import { getSupabasePublicEnv } from "@/lib/supabase/env";
import { redirectWithCookies, updateSession } from "@/lib/supabase/proxy";

function publicEnvOrNull() {
  try {
    return getSupabasePublicEnv();
  } catch {
    return null;
  }
}

/**
 * Next 16 proxy (the renamed middleware). Refreshes the Supabase session cookies and makes the
 * optimistic sign-in checks: no session on /app/* goes to /sign-in and on /m/* (except sign-in
 * and invite links) to /m/sign-in; a signed-in visitor on /sign-in or /sign-up goes to the app;
 * a worker's session on the manager app goes to the worker app, and a manager who has not chosen a
 * password since confirming their address goes to /set-password (proxyDecision, slice 1.13).
 *
 * This is not the authorisation boundary. Pages check the session, organisation and role next
 * to the data (src/server/identity/session.ts), and row-level security checks every query.
 */
export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  // Slice AP.4: while Metalira's maintenance page is on, the customer app, the worker app and
  // sign-in show it (503); the admin portal is never covered (src/lib/maintenance.ts).
  if (isMaintenancePath(pathname)) {
    const maintenance = await readMaintenance(publicEnvOrNull());
    if (maintenance.active) {
      return NextResponse.rewrite(new URL(MAINTENANCE_PATH, request.url), {
        status: 503,
        headers: { "Retry-After": "300", "Cache-Control": "no-store" },
      });
    }
  }
  const { response, userId, isWorker, needsPassword } = await updateSession(request);
  const decision = proxyDecision(pathname, search, userId !== null, isWorker, needsPassword);
  if (decision.type === "redirect") {
    return redirectWithCookies(request, decision.location, response);
  }
  return response;
}

export const config = {
  // Only routes that read the session. Server Functions post to these same paths, so they are
  // covered too. /auth/* route handlers manage their own cookies.
  matcher: [
    "/app/:path*",
    "/m",
    "/m/:path*",
    "/sign-in",
    "/sign-up",
    "/no-access",
    "/join/:path*",
    "/onboard/:path*",
    "/set-password",
    // Slice AP.1: the admin portal refreshes the session here too; its layout checks the rest.
    "/admin",
    "/admin/:path*",
  ],
};
