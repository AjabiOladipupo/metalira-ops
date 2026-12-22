import { NextResponse, type NextRequest } from "next/server";

import { proxyDecision } from "@/lib/auth/routes";
import {
  COMPANY_ASK_SESSION_HEADER,
  COMPANY_HEADER,
  COMPANY_NOW_HEADER,
  WRONG_COMPANY,
  proxyCompanyVerdict,
} from "@/lib/company-check";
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
  // Slice 13.15: a save from a tab left on another company stops here, before anything runs.
  const company = proxyCompanyVerdict({
    method: request.method,
    pathname,
    header: request.headers.get(COMPANY_HEADER),
    askSession: request.headers.has(COMPANY_ASK_SESSION_HEADER),
    chosen: request.cookies.get(ACTIVE_ORG_COOKIE)?.value,
  });
  if (company.kind === "refuse") {
    return new NextResponse(WRONG_COMPANY, {
      status: 409,
      headers: {
        [COMPANY_NOW_HEADER]: company.now,
        "Cache-Control": "no-store",
        "Content-Type": "text/plain; charset=utf-8",
      },
    });
  }
  const { response, userId, isWorker, needsPassword } = await updateSession(request);
  // Old tabs, let through for now: a bare count, to know when refusing them would harm nobody.
  if (company.kind === "count-missing" && userId !== null) console.warn("company.header_missing");
  const decision = proxyDecision(pathname, search, userId !== null, isWorker, needsPassword);
  if (decision.type === "redirect") {
    return redirectWithCookies(request, decision.location, response);
  }
  // Slice 13.14: a tab can tell which company the browser is in, from the first page after this.
  if (request.method === "GET" && (pathname === "/app" || pathname.startsWith("/app/"))) {
    const twin = twinToSet(
      request.cookies.get(ACTIVE_ORG_COOKIE)?.value,
      request.cookies.get(OPEN_COMPANY_COOKIE)?.value,
    );
    if (twin) {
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
    "/m",
    "/m/:path*",
    "/sign-in",
    "/sign-up",
    "/no-access",
    "/join/:path*",
    "/onboard/:path*",
    "/set-password",
    // Slice GS.1: where a new owner who signed up with Google names their company.
    "/create-company",
    // Slice AP.1: the admin portal refreshes the session here too; its layout checks the rest.
    "/admin",
    "/admin/:path*",
  ],
};
