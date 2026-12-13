import { NextResponse, type NextRequest } from "next/server";

import { cleanAdminInviteToken } from "@/server/admin/invites";
import { ADMIN_JOIN_COOKIE, ADMIN_JOIN_COOKIE_MAX_AGE, ADMIN_PATHS } from "@/server/admin/paths";

/**
 * Slice AP.1 (security review M1): an admin invite link, `/admin/join/<token>`. The token leaves
 * the address bar at once: it goes into an httpOnly cookie on /admin and the browser is sent to
 * `/admin/join`, which reads it from there. Nothing is looked up here. The cookie is SameSite=Lax,
 * not Strict: the link is opened from an email (another site), and a Strict cookie set on that
 * navigation is not sent on the redirect that follows it.
 */
export async function GET(request: NextRequest, ctx: RouteContext<"/admin/join/[token]">) {
  const { token: raw } = await ctx.params;
  const token = cleanAdminInviteToken(raw);
  const response = NextResponse.redirect(new URL(ADMIN_PATHS.join, request.url), 303);
  response.headers.set("referrer-policy", "no-referrer");
  response.headers.set("cache-control", "no-store");
  if (token) {
    response.cookies.set(ADMIN_JOIN_COOKIE, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/admin",
      maxAge: ADMIN_JOIN_COOKIE_MAX_AGE,
    });
  }
  return response;
}
