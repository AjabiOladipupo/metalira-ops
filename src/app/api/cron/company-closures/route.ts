import { runCompanyClosureJob } from "@/server/data-export/closure";
import { isCronRequest } from "@/server/people/imports/sweep";
import { cronRoute } from "@/server/ops/cron-runs";

// Daily Vercel Cron job (vercel.json, 05:00): slice 9.2's account closures. Emails every owner
// when a company's account closes, 14 days and 1 day before its data is due for deletion, and when
// it reopens; then reports the companies due for deletion. It deletes nothing unless the
// server-only flag COMPANY_DELETION_ENABLED is exactly "true" (off by default, waiting for the
// lawyer and accountant). Vercel sends `Authorization: Bearer <CRON_SECRET>`; without it every
// request gets an empty 404.

export const maxDuration = 300;

async function handle(request: Request): Promise<Response> {
  if (!isCronRequest(request.headers.get("authorization"))) {
    return new Response(null, { status: 404 });
  }
  const result = await runCompanyClosureJob();
  return Response.json(result);
}

/** Slice AP.4: the run is recorded for the admin portal's system health page. */
export const GET = cronRoute("company-closures", handle);
