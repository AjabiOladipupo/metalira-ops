import { cronRoute } from "@/server/ops/cron-runs";
import { runChecklistsDaily } from "@/server/people/checklists-daily";
import { isCronRequest } from "@/server/people/imports/sweep";

// Daily Vercel Cron job (vercel.json, 05:40), slice 2.3: joiner and leaver lists put right and closed, and one
// email to each manager named on a new one. Before the 06:00 run, so the morning email counts today's tasks.
// Vercel sends `Authorization: Bearer <CRON_SECRET>`; without a configured secret, or with the wrong one,
// every request gets an empty 404, so the route is not revealed.

export const maxDuration = 60;

async function handle(request: Request): Promise<Response> {
  if (!isCronRequest(request.headers.get("authorization"))) {
    return new Response(null, { status: 404 });
  }
  try {
    return Response.json(await runChecklistsDaily(Date.now() + 45_000));
  } catch (error) {
    console.error("checklists.daily_failed:", error instanceof Error ? error.name : "unknown");
    return Response.json({ ok: false }, { status: 500 });
  }
}

/** Slice AP.4: the run is recorded for the admin portal's system health page. */
export const GET = cronRoute("checklists", handle);
