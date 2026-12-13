import "server-only";

import { createElement } from "react";
import { z } from "zod";

import { emailAppUrl } from "./config";
import { emailSafeName } from "./index";
import { sendEmail, type SendEmailResult } from "./send";
import { emailDisplayName } from "./team";
import { CompanyHoldEmail, companyHoldSubject } from "./templates/company-hold";

/**
 * Slice AP.3: the notice to a company's owner when Metalira support suspends or bans the company,
 * or lifts either. The company, the kind, the recipient and the moment make the idempotency key,
 * so a retry never sends twice. Never the reason or the admin's name.
 */
const holdSchema = z.object({
  to: z.email(),
  organisationId: z.uuid(),
  organisationName: emailSafeName,
  kind: z.enum(["suspended", "banned", "suspension_lifted", "ban_lifted"]),
  at: z.string().min(1).max(40),
  /** The recipient's place in the list, for the idempotency key (never the address). */
  index: z.number().int().min(0).max(100),
});

export async function sendCompanyHoldEmail(
  input: z.input<typeof holdSchema>,
): Promise<SendEmailResult> {
  const data = holdSchema.parse(input);
  const organisationName = emailDisplayName(data.organisationName);
  return sendEmail({
    to: data.to,
    subject: companyHoldSubject(data.kind, organisationName),
    react: createElement(CompanyHoldEmail, {
      kind: data.kind,
      organisationName,
      appUrl: emailAppUrl(),
    }),
    tags: [{ name: "type", value: `company_${data.kind}` }],
    idempotencyKey: `company-hold/${data.organisationId}/${data.kind}/${data.at}/${data.index}`,
  });
}
