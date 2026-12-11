import "server-only";

import { createElement } from "react";
import { z } from "zod";

import { emailAppUrl } from "./config";
import { emailSafeName } from "./index";
import { sendEmail, type SendEmailResult } from "./send";
import { emailDisplayName } from "./team";
import { SignInLockedEmail, signInLockedSubject } from "./templates/sign-in-locked";

/**
 * Slice 9.0 (security review M2): the email to an owner when one of the company's manager logins
 * is locked after too many wrong passwords. The lock, the company and the recipient make the
 * idempotency key, so a retry never sends twice. No address, IP or password is ever in it.
 */

const lockedSchema = z.object({
  to: z.email(),
  lockId: z.uuid(),
  organisationId: z.uuid(),
  recipientId: z.uuid(),
  organisationName: emailSafeName,
  failures: z.number().int().positive(),
  minutes: z.number().int().positive(),
  until: z.string().min(1).max(40),
});

export async function sendSignInLockedEmail(
  input: z.input<typeof lockedSchema>,
): Promise<SendEmailResult> {
  const data = lockedSchema.parse(input);
  const organisationName = emailDisplayName(data.organisationName);
  return sendEmail({
    to: data.to,
    subject: signInLockedSubject(organisationName),
    react: createElement(SignInLockedEmail, {
      organisationName,
      failures: data.failures,
      minutes: data.minutes,
      until: data.until,
      appUrl: emailAppUrl(),
    }),
    tags: [{ name: "type", value: "sign_in_locked" }],
    idempotencyKey: `sign-in-locked/${data.lockId}/${data.organisationId}/${data.recipientId}`,
  });
}
