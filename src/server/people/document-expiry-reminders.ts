import "server-only";

import { z } from "zod";

import { createAdminSupabase } from "@/server/supabase/admin";
import { emailWorkerNotice } from "@/server/workforce/notify";

const sentSchema = z.array(
  z.object({ organisationId: z.string(), workerId: z.string(), itemId: z.string() }),
);

/**
 * Slice 4.5: a person's own paper expires soon. The database picks the papers, once each, and adds
 * the inbox message; the email says something is waiting in the app and names no paper. Within the
 * shared caps for emails to workers.
 *
 * No email starts after `deadline`, so the letters job after it still runs. Past it before the
 * start, nothing is picked and tomorrow's run takes it; past it part way, the messages are already
 * in the inbox and the count not emailed is logged.
 */
export async function runDocumentExpiryReminders(
  deadline: number,
): Promise<{ sent: number; notEmailed: number }> {
  if (Date.now() >= deadline) {
    console.error("people.document_expiry_skipped: no time left");
    return { sent: 0, notEmailed: 0 };
  }
  const admin = createAdminSupabase({ channel: "system" });
  const { data, error } = await admin.rpc("send_document_expiry_reminders", { p_limit: 100 });
  if (error) throw new Error(`Could not send document reminders (${error.code})`);
  const sent = sentSchema.parse(data);
  let notEmailed = 0;
  for (const [i, n] of sent.entries()) {
    if (Date.now() >= deadline) {
      notEmailed = sent.length - i;
      console.error(`people.document_expiry_emails_left: ${notEmailed}`);
      break;
    }
    try {
      await emailWorkerNotice(
        { organisationId: n.organisationId, workerId: n.workerId },
        n.itemId,
        {
          kind: "document_expiring",
          title: "A document of yours expires soon",
          body: "Open My documents in the app to see which one.",
          link: "/m/me/documents",
        },
      );
    } catch (e) {
      console.error(
        "people.document_expiry_email_failed:",
        e instanceof Error ? e.name : "unknown",
      );
    }
  }
  return { sent: sent.length, notEmailed };
}
