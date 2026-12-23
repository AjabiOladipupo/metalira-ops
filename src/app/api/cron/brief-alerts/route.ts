import { sendBriefAlerts } from "@/server/alerts/send";
import { cronRoute } from "@/server/ops/cron-runs";
import { isCronRequest } from "@/server/people/imports/sweep";

// Vercel Cron job every 30 minutes (vercel.json; needs Vercel Pro), slice ML.2: a phone alert that
// the morning brief is ready, once a day each, inside the person's hours. Vercel sends
// `Authorization: Bearer <CRON_SECRET>`; without a configured secret, or with the wrong one, every
// request gets an empty 404, so the route is not revealed.

/** The run stops itself after 48 seconds. */
export const maxDuration = 60;

async function handle(request: Request): Promise<Response> {
  if (!isCronRequest(request.headers.get("authorization"))) {
    return new Response(null, { status: 404 });
  }
  try {
    return Response.json({ told: await sendBriefAlerts() });
  } catch (error) {
    // By code only: a database message could hold a row.
    console.error("phone_alerts.brief_failed:", error instanceof Error ? error.message : "unknown");
    return Response.json({ told: 0 }, { status: 500 });
  }
}

/** Slice AP.4: the run is recorded for the admin portal's system health page. */
export const GET = cronRoute("brief-alerts", handle);
