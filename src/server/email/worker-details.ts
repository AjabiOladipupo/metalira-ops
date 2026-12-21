import "server-only";

import { createElement } from "react";
import { z } from "zod";

import { emailAppUrl } from "./config";
import { emailSafeName } from "./index";
import { sendEmail, type SendEmailResult } from "./send";
import { emailDisplayName } from "./team";
import { WorkerDetailsEmail, workerDetailsSubject } from "./templates/worker-details";

/**
 * The details-link email (slice 11.11): one message to the address the company holds for the
 * employee. Names are checked again because they reach an email from Metalira's domain; the
 * address comes from the employee's record, never from a form.
 */

function lagosDate(at: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Africa/Lagos",
  }).format(at);
}

const schema = z.object({
  to: z.email(),
  linkId: z.uuid(),
  organisationName: emailSafeName,
  askedBy: emailSafeName.nullable(),
  firstName: emailSafeName,
  sections: z
    .string()
    .min(1)
    .max(120)
    .regex(/^[A-Za-z ,]+$/),
  checkKind: z.enum(["phone", "staff_id"]),
  url: z.url({ protocol: /^https?$/ }),
  expiresAt: z.date(),
});

/** The link, once per token (a link made again has a new expiry, so a new key). */
export async function sendWorkerDetailsEmail(
  input: z.input<typeof schema>,
): Promise<SendEmailResult> {
  const e = schema.parse(input);
  const organisationName = emailDisplayName(e.organisationName);
  return sendEmail({
    to: e.to,
    subject: workerDetailsSubject(organisationName),
    react: createElement(WorkerDetailsEmail, {
      organisationName,
      askedBy: emailDisplayName(e.askedBy),
      firstName: e.firstName,
      sections: e.sections,
      checkPhrase: e.checkKind === "phone" ? "your phone number" : "your staff ID",
      url: e.url,
      expiresOn: lagosDate(e.expiresAt),
      appUrl: emailAppUrl(),
    }),
    tags: [{ name: "type", value: "worker_details_link" }],
    idempotencyKey: `worker-details/${e.linkId}/${e.expiresAt.getTime()}`,
  });
}
