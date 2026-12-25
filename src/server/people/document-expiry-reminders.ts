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
 */
export async function runDocumentExpiryReminders(): Promise<{ sent: number }> {
  const admin = createAdminSupabase({ channel: "system" });
  const { data, error } = await admin.rpc("send_document_expiry_reminders", { p_limit: 100 });
  if (error) throw new Error(`Could not send document reminders (${error.code})`);
  const sent = sentSchema.parse(data);
  for (const n of sent) {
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
  return { sent: sent.length };
}
