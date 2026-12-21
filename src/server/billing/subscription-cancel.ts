import "server-only";

import { randomUUID } from "node:crypto";

import { createElement } from "react";

import { addDays, formatDate } from "@/lib/dates";
import { errorSummary } from "@/lib/observability/scrub";
import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import {
  SubscriptionEmail,
  subscriptionSubject,
  type CancelNoticeKind,
} from "@/server/email/templates/subscription";
import { createAdminSupabase } from "@/server/supabase/admin";

import { subscriptionOwnerAddresses } from "./subscription-job";

/**
 * Slice 11.16: tells every owner when the plan is cancelled or the cancel is undone. Sent after the
 * change committed, best effort: a failed email never undoes it (errors are logged by name only,
 * never an address). The text carries the company's name and the last day only. The database
 * allows 4 cancel changes a company a day, so this sends a handful at most. The secret key is
 * used here only to read the owners' addresses and the company's name (server code under
 * src/server/, as the daily job does).
 */
export async function sendCancelNotice(
  kind: CancelNoticeKind,
  organisationId: string,
  effectiveOn: string | null,
): Promise<number> {
  try {
    const admin = createAdminSupabase({ channel: "system" });
    const addresses = await subscriptionOwnerAddresses(admin, organisationId);
    if (addresses.length === 0) return 0;
    const { data: org } = await admin
      .from("organisations")
      .select("name")
      .eq("id", organisationId)
      .maybeSingle();
    const appUrl = emailAppUrl();
    const organisationName = emailDisplayName(org?.name ?? null);
    const event = randomUUID();
    let sent = 0;
    for (const [i, to] of addresses.entries()) {
      try {
        await sendEmail({
          to,
          subject: subscriptionSubject(kind, organisationName),
          react: createElement(SubscriptionEmail, {
            kind,
            organisationName,
            date: effectiveOn ? formatDate(addDays(effectiveOn, -1)) : undefined,
            billingUrl: `${appUrl}/app/settings/subscription`,
            appUrl,
          }),
          tags: [{ name: "type", value: `subscription_${kind}` }],
          idempotencyKey: `subscription/${organisationId}/${kind}/${event}/${i}`,
        });
        sent += 1;
      } catch (sendError) {
        console.error("subscription.cancel_email_failed:", errorSummary(sendError));
      }
    }
    return sent;
  } catch (error) {
    console.error("subscription.cancel_notice_failed:", errorSummary(error));
    return 0;
  }
}
