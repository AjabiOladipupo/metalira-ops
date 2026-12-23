import { runChatFileSweep } from "@/server/chat/file-storage";
import { emailReportsUntold } from "@/server/chat/report-email";
import { cronRoute } from "@/server/ops/cron-runs";
import { isCronRequest } from "@/server/people/imports/sweep";

// Hourly Vercel Cron job (vercel.json, slice 14.4a): lets go of chat files nobody sent for 3 hours and
// deletes those of messages removed 7 days ago. Hourly, not daily, because a file on its way takes room
// from everyone's. Vercel sends `Authorization: Bearer <CRON_SECRET>`; without a configured secret, or
// with the wrong one, every request gets an empty 404, so the route is not revealed.

export const maxDuration = 60;

async function handle(request: Request): Promise<Response> {
  if (!isCronRequest(request.headers.get("authorization"))) {
    return new Response(null, { status: 404 });
  }
  // Slice 14.6: here because it runs often. Its failure doesn't stop the files, nor theirs it.
  const [files, reports] = await Promise.allSettled([runChatFileSweep(), emailReportsUntold()]);
  if (files.status === "rejected") throw files.reason;
  if (reports.status === "rejected") throw reports.reason;
  return Response.json({ ...files.value, ...reports.value });
}

/** Slice AP.4: the run is recorded for the admin portal's system health page. */
export const GET = cronRoute("chat-files", handle);
