import { retryReceipts } from "@/server/business/collections/receipts";
import { runBillingReminders } from "@/server/business/collections/reminders";
import { isCronRequest } from "@/server/people/imports/sweep";
import { cronRoute } from "@/server/ops/cron-runs";

// Daily Vercel Cron job (vercel.json, 08:00 UTC, 09:00 in Lagos): retries client receipts that
// didn't go (slice 6.6) and sends the invoice reminders due today (slice 6.8, decision 21), one email per client, inside the billing email caps (decision
// 20). Phase 6's one added cron: Vercel's Hobby plan runs each cron once a day and allows far
// more than this project's eight. Vercel sends `Authorization: Bearer <CRON_SECRET>`; without a
// configured secret, or with the wrong one, every request gets an empty 404, so the route is not
// revealed. The response carries counts only.

/** Seconds the run may take; new emails stop starting after 30 (the rest go tomorrow). */
export const maxDuration = 60;

function notFound() {
  return new Response(null, { status: 404 });
}

async function handle(request: Request): Promise<Response> {
  if (!isCronRequest(request.headers.get("authorization"))) {
    return notFound();
  }
  // Slice 6.6's step, moved here: client receipts whose PDF or email didn't go when the payment
  // was confirmed (an email over yesterday's cap goes today). Receipts go first: they confirm
  // money already received.
  let clientReceiptsDelivered: number | null = null;
  try {
    clientReceiptsDelivered = (await retryReceipts()).delivered;
  } catch (error) {
    console.error("receipt.retry_failed:", error instanceof Error ? error.name : "unknown error");
  }
  try {
    const result = await runBillingReminders({ deadline: Date.now() + 30_000 });
    return Response.json({ ...result, clientReceiptsDelivered });
  } catch (error) {
    // By name only: a message could carry a value.
    console.error("billing.reminders_failed:", error instanceof Error ? error.name : "unknown");
    return Response.json({ ok: false, clientReceiptsDelivered }, { status: 500 });
  }
}

/** Slice AP.4: the run is recorded for the admin portal's system health page. */
export const GET = cronRoute("billing", handle);
