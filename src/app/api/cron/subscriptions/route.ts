import { runSubscriptionJob } from "@/server/billing/subscription-job";
import { isCronRequest } from "@/server/people/imports/sweep";
import { cronRoute } from "@/server/ops/cron-runs";

// Daily Vercel Cron job (vercel.json, 06:30 UTC): slice 9.4's subscriptions. Starts each paid
// period and issues its invoice (the active workers counted by the database), works each
// company's status out again (past due, grace, read-only) and emails every owner the notices due,
// once each. Vercel sends `Authorization: Bearer <CRON_SECRET>`; without it every request gets an
// empty 404. The response carries counts only.

export const maxDuration = 60;

async function handle(request: Request): Promise<Response> {
  if (!isCronRequest(request.headers.get("authorization"))) {
    return new Response(null, { status: 404 });
  }
  try {
    const result = await runSubscriptionJob({ deadline: Date.now() + 45_000 });
    return Response.json(result);
  } catch (error) {
    console.error("subscription.job_failed:", error instanceof Error ? error.name : "unknown");
    return Response.json({ ok: false }, { status: 500 });
  }
}

/** Slice AP.4: the run is recorded for the admin portal's system health page. */
export const GET = cronRoute("subscriptions", handle);
