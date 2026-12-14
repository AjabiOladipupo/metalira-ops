import "server-only";

import { createElement } from "react";
import { z } from "zod";

import { emailAppUrl } from "./config";
import { emailSafeName } from "./index";
import { sendEmail, type SendEmailResult } from "./send";
import { emailDisplayName } from "./team";
import { SupportNoticeEmail, supportNoticeSubject } from "./templates/support-notice";

/**
 * Slice AP.5 (security review M2, L7): the notice to a login's own address after Metalira support
 * unlocks its sign-in or signs it out everywhere. Keyed by the platform log row, so a retry never
 * sends twice. Never the reason or the admin's name.
 */
const noticeSchema = z.object({
  to: z.email(),
  organisationName: emailSafeName,
  kind: z.enum(["sign_in_unlocked", "signed_out"]),
  logId: z.number().int().positive(),
});

export async function sendSupportNoticeEmail(
  input: z.input<typeof noticeSchema>,
): Promise<SendEmailResult> {
  const data = noticeSchema.parse(input);
  return sendEmail({
    to: data.to,
    subject: supportNoticeSubject(data.kind),
    react: createElement(SupportNoticeEmail, {
      kind: data.kind,
      organisationName: emailDisplayName(data.organisationName),
      appUrl: emailAppUrl(),
    }),
    tags: [{ name: "type", value: `support_${data.kind}` }],
    idempotencyKey: `support-notice/${data.logId}`,
  });
}
