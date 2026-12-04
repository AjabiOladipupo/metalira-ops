import "server-only";

import { emailWorkerNotice } from "@/server/workforce/notify";

import type { RemindResult } from "./certificates";

/**
 * The email half of renewal reminders (slice L2.16): the database already added each worker's
 * inbox item (remind_certificate_renewals); this emails the same fixed text within the worker
 * notice caps. Runs after the change is saved and never undoes it. `organisationId` comes from the
 * verified session and each worker id from the database's own answer. Logs error names only.
 */
export async function emailCertificateReminders(
  organisationId: string,
  result: RemindResult,
): Promise<number> {
  let emailed = 0;
  for (const o of result.outcomes) {
    if (o.status !== "sent" || !o.workerId || !o.itemId || !o.title || !o.body) continue;
    try {
      const sent = await emailWorkerNotice({ organisationId, workerId: o.workerId }, o.itemId, {
        kind: "certificate_renewal",
        title: o.title,
        body: o.body,
        link: "/m/me/certificates",
      });
      if (sent === "sent") emailed += 1;
    } catch (error) {
      console.error(
        "certificates.reminder_email_failed:",
        error instanceof Error ? error.name : "unknown error",
      );
    }
  }
  return emailed;
}
