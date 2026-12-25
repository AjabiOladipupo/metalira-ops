import { NextResponse, type NextRequest } from "next/server";

import { proxyDecision } from "@/lib/auth/routes";
import { COMPANY_HEADER, saysNoCompany } from "@/lib/company-check";
import { OPEN_COMPANY_COOKIE, twinToSet } from "@/lib/company-tab";
import { isMaintenancePath, MAINTENANCE_PATH } from "@/lib/maintenance";
import { redirectWithCookies, updateSession } from "@/lib/supabase/proxy";
import { ACTIVE_ORG_COOKIE, ACTIVE_ORG_COOKIE_OPTIONS } from "@/server/identity/active-org";
import { MAINTENANCE_TEST_COOKIE, maintenanceFor } from "@/server/ops/maintenance";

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
    const maintenance = await maintenanceFor(request.cookies.get(MAINTENANCE_TEST_COOKIE)?.value);
    if (maintenance.active) {
      // Review L6: anything but a page read (a Server Function's POST included) answers a plain
      // 503 before it reaches the app, so nothing changes while the page is on.
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new NextResponse("We're updating Metalira Ops. Try again shortly.", {
          status: 503,
          headers: {
            "Retry-After": "300",
            "Cache-Control": "no-store",
            "Content-Type": "text/plain; charset=utf-8",
          },
        });
      }
      return NextResponse.rewrite(new URL(MAINTENANCE_PATH, request.url), {
        status: 503,
        headers: { "Retry-After": "300", "Cache-Control": "no-store" },
      });
    }
  }
  const { response, userId, isWorker, needsPassword } = await updateSession(request);
  // Slice 13.15: a bare count of old tabs, to know when refusing them would harm nobody.
  if (
    userId !== null &&
    saysNoCompany(request.method, pathname, request.headers.get(COMPANY_HEADER))
  ) {
    console.warn("company.header_missing");
  }
  const decision = proxyDecision(pathname, search, userId !== null, isWorker, needsPassword);
  if (decision.type === "redirect") {
    return redirectWithCookies(request, decision.location, response);
  }
  // Slice 13.14: the readable copy a tab looks at always says what the choice itself says.
  if (request.method === "GET" && (pathname === "/app" || pathname.startsWith("/app/"))) {
    const twin = twinToSet(
      request.cookies.get(ACTIVE_ORG_COOKIE)?.value,
      request.cookies.get(OPEN_COMPANY_COOKIE)?.value,
    );
    if (twin === null) response.cookies.delete(OPEN_COMPANY_COOKIE);
    else if (twin) {
      response.cookies.set(OPEN_COMPANY_COOKIE, twin, {
        ...ACTIVE_ORG_COOKIE_OPTIONS,
        httpOnly: false,
      });
    }
  }
  return response;
}

export const config = {
  // Only routes that read the session. Server Functions post to these same paths, so they are
  // covered too. /auth/* route handlers manage their own cookies.
  matcher: [
    "/app/:path*",
    // Slice 4.3b: the pages of a manager limited to branches.
    "/branch",
    "/branch/:path*",
    "/m",
    "/m/:path*",
    "/sign-in",
    "/sign-up",
    "/no-access",
    "/join/:path*",
    "/onboard/:path*",
    "/set-password",
    // Slice 2.6a: the two-step code page keeps its session fresh while someone fetches their phone.
    "/two-step",
    "/two-step/:path*",
    // Slice GS.1: where a new owner who signed up with Google names their company.
    "/create-company",
    // Slice AP.1: the admin portal refreshes the session here too; its layout checks the rest.
    "/admin",
    "/admin/:path*",
  ],
};
