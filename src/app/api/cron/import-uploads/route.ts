import { isCronRequest, runImportUploadSweep } from "@/server/people/imports/sweep";
import { cronRoute } from "@/server/ops/cron-runs";

// Daily Vercel Cron job (vercel.json): removes employee-file uploads the import flow never got
// to. Vercel sends `Authorization: Bearer <CRON_SECRET>`; without a configured secret, or with
// the wrong one, every request gets an empty 404, so the route is not revealed.

function notFound() {
  return new Response(null, { status: 404 });
}

async function handle(request: Request): Promise<Response> {
  if (!isCronRequest(request.headers.get("authorization"))) {
    return notFound();
  }
  const result = await runImportUploadSweep();
  return Response.json(result);
}

/** Slice AP.4: the run is recorded for the admin portal's system health page. */
export const GET = cronRoute("import-uploads", handle);
