import { isCronRequest } from "@/server/people/imports/sweep";
import { runCertificateDigest } from "@/server/people/certificate-digest";
import { runProbationReminders } from "@/server/people/probation-reminders";
import { runDocumentExpiryReminders } from "@/server/people/document-expiry-reminders";
import { runLettersDaily } from "@/server/people/letters-daily";
import { runQueryReminders } from "@/server/people/query-reminders";
import { runLowStockDigest } from "@/server/materials/low-stock-digest";
import { createDigestCoverage, runDailyDigest } from "@/server/home/daily-digest";
import { runTaskReminders } from "@/server/projects/task-reminders";
import { cronRoute } from "@/server/ops/cron-runs";

// Daily Vercel Cron job (vercel.json, 06:00): reminds each worker the day before a query's
// reply-by date while it still awaits their reply (slice 4.6), by inbox and by email within the
// caps. Vercel sends `Authorization: Bearer <CRON_SECRET>`; without a configured secret, or with
// the wrong one, every request gets an empty 404, so the route is not revealed.

/** Seconds the run may take: up to 3 passes of 100 notices, 4 at a time. */
export const maxDuration = 60;

function notFound() {
  return new Response(null, { status: 404 });
}

async function handle(request: Request): Promise<Response> {
  if (!isCronRequest(request.headers.get("authorization"))) {
    return notFound();
  }
  const startedAt = Date.now();
  // Slice 11.14: the manager's morning email, "Today at <company>", goes first and notes what each
  // email that went carried, so the emails it replaces (certificates, probation, low stock, task
  // reminders) are skipped only for managers it really reached, with that news in it. A failed or
  // late run leaves the note empty and every one of those emails goes as before. It never fails
  // the rest.
  const coverage = createDigestCoverage();
  const dailyDigest = await runDailyDigest({ startedAt, coverage }).catch((error: unknown) => {
    console.error("home.daily_digest_run_failed:", error instanceof Error ? error.name : "unknown");
    return null;
  });
  const result = await runQueryReminders();
  // Slice L2.16: the same daily run sends the managers' certificate digest (counts only), after
  // the reminders; a failed digest never fails the reminders.
  const certificates = await runCertificateDigest({ coverage }).catch((error: unknown) => {
    console.error(
      "people.certificate_digest_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return null;
  });
  // Slice L2.18: probation reminders to HR (one per probation, 14 days before it ends or when
  // overdue with no reminder yet); a failure never fails the rest.
  const probation = await runProbationReminders({ coverage }).catch((error: unknown) => {
    console.error(
      "people.probation_reminders_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return null;
  });
  // Slice 7.2: the daily low-stock email to keepers and operations managers (counts and item
  // names only); a failure never fails the rest.
  const lowStock = await runLowStockDigest({ coverage }).catch((error: unknown) => {
    console.error(
      "stores.low_stock_digest_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return null;
  });
  // Slice 8.1: overdue project-task reminders (the day after a deadline, then weekly while the
  // task stays open; once per task per day at most); a failure never fails the rest.
  const tasks = await runTaskReminders({ startedAt, coverage }).catch((error: unknown) => {
    console.error(
      "projects.task_reminders_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return null;
  });
  // Slice 4.5: tells each person, once, that a paper of theirs expires soon (a company switch,
  // off by default); a failure never fails the rest.
  const documents = await runDocumentExpiryReminders(startedAt + 35_000).catch((error: unknown) => {
    console.error(
      "people.document_expiry_reminders_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return null;
  });
  // Slice 2.2a: policies to people who joined, reminders about letters, and signed copies still to file; a
  // failure never fails the rest.
  const letters = await runLettersDaily(startedAt + 45_000).catch((error: unknown) => {
    console.error("letters.daily_failed:", error instanceof Error ? error.name : "unknown");
    return null;
  });
  return Response.json({
    letters,
    ...result,
    certificates,
    probation,
    lowStock,
    tasks,
    documents,
    dailyDigest,
  });
}

/** Slice AP.4: the run is recorded for the admin portal's system health page. */
export const GET = cronRoute("query-reminders", handle);
