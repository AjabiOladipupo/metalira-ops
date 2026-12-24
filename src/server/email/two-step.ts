import "server-only";

import { createHash } from "node:crypto";

import { createElement } from "react";
import { z } from "zod";

import { emailAppUrl } from "./config";
import { sendEmail, type SendEmailResult } from "./send";
import { emailDisplayName } from "./team";
import { TwoStepEmail, twoStepSubject } from "./templates/two-step";

/** Slice 2.6a: the emails about two-step sign-in. `eventId` and the recipient make the key. */
const schema = z.object({
  kind: z.enum([
    "on",
    "off",
    "device_added",
    "device_removed",
    "reset",
    "support_reset",
    "locked",
    "support_confirm",
    "support_waiting",
    "email_code",
    "rule_relaxed",
    "portal_removed",
  ]),
  to: z.email(),
  toPerson: z.boolean(),
  personName: z.string().max(200),
  eventId: z.string().min(1).max(100),
  at: z.string().max(60).optional(),
  link: z.url().optional(),
  /** email_code only: proves the address before two-step is switched on. It signs nobody in. */
  emailCode: z
    .string()
    .regex(/^\d{8}$/)
    .optional(),
});
export type TwoStepEmailInput = z.input<typeof schema>;

export async function sendTwoStepEmail(input: TwoStepEmailInput): Promise<SendEmailResult> {
  const { to, eventId, personName, ...data } = schema.parse(input);
  const props = { ...data, personName: emailDisplayName(personName), appUrl: emailAppUrl() };
  return sendEmail({
    to,
    subject: twoStepSubject(props),
    react: createElement(TwoStepEmail, props),
    testInbox: true,
    tags: [{ name: "type", value: `two_step_${data.kind}` }],
    idempotencyKey: `two-step/${data.kind}/${eventId}/${createHash("sha256").update(to).digest("hex").slice(0, 16)}`,
  });
}
