import { rememberCompany } from "@/server/identity/company-choice";
import { switchOrganisationSchema } from "@/server/identity/schemas";
import { getSession } from "@/server/identity/session";
import { isCrossSiteRequest } from "@/lib/cross-site";

/**
 * "Switch back to <company>" on a tab that still shows it (slice 13.14): the same choice as the
 * company menu, checked against the person's own manager memberships, but without leaving the
 * page, so what they typed stays. A plain request, not a Server Action: the save it lets through
 * is already waiting in Next's queue of actions, and another action would wait behind it.
 */
const answer = (status: number) =>
  new Response(null, { status, headers: { "cache-control": "private, no-store" } });

export async function POST(request: Request) {
  // Same origin only; a cross-site form can't send JSON without a preflight either.
  if (request.headers.get("origin") === null || isCrossSiteRequest(request)) return answer(403);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return answer(415);
  }
  const parsed = switchOrganisationSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return answer(400);
  const session = await getSession();
  if (!session) return answer(401);
  const { organisationId } = parsed.data;
  if (!session.managerMemberships.some((m) => m.organisationId === organisationId)) {
    return answer(403);
  }
  await rememberCompany(organisationId);
  return answer(204);
}
