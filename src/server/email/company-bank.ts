import "server-only";

import { createElement } from "react";
import { z } from "zod";

import { emailAppUrl } from "./config";
import { sendEmail, type SendEmailResult } from "./send";
import { emailDisplayName } from "./team";
import {
  CompanyBankAppliedEmail,
  CompanyBankApprovedEmail,
  CompanyBankApproverLeftEmail,
  CompanyBankRequestedEmail,
  CompanyBankSoloEmail,
  CompanyBankSoloReminderEmail,
  companyBankAppliedSubject,
  companyBankApprovedSubject,
  companyBankApproverLeftSubject,
  companyBankRequestedSubject,
  companyBankSoloReminderSubject,
  companyBankSoloSubject,
} from "./templates/company-bank";

/**
 * Emails about the company bank account (slice 2.3). They name the account by bank and last
 * four digits only, never the full number. Names come from the database and are checked again
 * here; one that looks like a web address is left out for generic wording (`emailDisplayName`).
 * Each send has an idempotency key per request and recipient, so a retry never sends twice.
 * Addresses are never logged.
 */

const last4 = z.string().regex(/^\d{4}$/);
const dateTime = z.string().min(1).max(40);
/** Names are refused by the schema only when empty; anything odd falls back to generic wording. */
const name = z.string().trim().min(1).max(200);

const commonSchema = z.object({
  to: z.email(),
  accountId: z.uuid(),
  recipientId: z.uuid(),
  organisationName: name,
  bankName: name,
  last4,
});

const requestedSchema = commonSchema.extend({ requesterName: name.nullable() });

/** To one approver: a new collection account is waiting for a second person. */
export async function sendCompanyBankRequestedEmail(
  input: z.input<typeof requestedSchema>,
): Promise<SendEmailResult> {
  const data = requestedSchema.parse(input);
  const organisationName = emailDisplayName(data.organisationName);
  return sendEmail({
    to: data.to,
    subject: companyBankRequestedSubject(organisationName),
    react: createElement(CompanyBankRequestedEmail, {
      organisationName,
      requesterName: emailDisplayName(data.requesterName),
      bankName: emailDisplayName(data.bankName),
      last4: data.last4,
      appUrl: emailAppUrl(),
    }),
    tags: [{ name: "type", value: "company_bank_requested" }],
    idempotencyKey: `company-bank-requested/${data.accountId}/${data.recipientId}`,
  });
}

const approvedSchema = commonSchema.extend({
  at: dateTime,
  // Owner decision, 3 Dec 2026: a new member was involved, so the hold is 7 days.
  newMember: z.boolean().optional(),
});

/** To an owner or finance user: a second person approved; it takes effect after the hold. */
export async function sendCompanyBankApprovedEmail(
  input: z.input<typeof approvedSchema>,
): Promise<SendEmailResult> {
  const data = approvedSchema.parse(input);
  return sendEmail({
    to: data.to,
    subject: companyBankApprovedSubject(data.last4, data.newMember === true),
    react: createElement(CompanyBankApprovedEmail, {
      organisationName: emailDisplayName(data.organisationName),
      bankName: emailDisplayName(data.bankName),
      last4: data.last4,
      appliesAt: data.at,
      appUrl: emailAppUrl(),
      newMember: data.newMember === true,
    }),
    tags: [{ name: "type", value: "company_bank_approved" }],
    idempotencyKey: `company-bank-approved/${data.accountId}/${data.recipientId}`,
  });
}

/** To an owner or finance user: invoices now show this account. */
export async function sendCompanyBankAppliedEmail(
  input: z.input<typeof approvedSchema>,
): Promise<SendEmailResult> {
  const data = approvedSchema.parse(input);
  return sendEmail({
    to: data.to,
    subject: companyBankAppliedSubject(data.last4),
    react: createElement(CompanyBankAppliedEmail, {
      organisationName: emailDisplayName(data.organisationName),
      bankName: emailDisplayName(data.bankName),
      last4: data.last4,
      appliedAt: data.at,
      appUrl: emailAppUrl(),
    }),
    tags: [{ name: "type", value: "company_bank_applied" }],
    idempotencyKey: `company-bank-applied/${data.accountId}/${data.recipientId}`,
  });
}

const soloSchema = approvedSchema.extend({
  // The cancel link: our own app's URL with the token in the path.
  cancelUrl: z
    .url()
    .max(400)
    .refine((url) => url.startsWith(`${emailAppUrl()}/`), "Not this app's link"),
  // When the hold ends (ISO), so each hold is its own email.
  holdEndsAt: z.iso.datetime({ offset: true }),
});

/**
 * To the owner (FP.3): they changed the account alone; it takes effect after 7 days, and the
 * cancel link stops it without signing in. The link is never logged.
 */
export async function sendCompanyBankSoloEmail(
  input: z.input<typeof soloSchema>,
): Promise<SendEmailResult> {
  const data = soloSchema.parse(input);
  return sendEmail({
    to: data.to,
    subject: companyBankSoloSubject(data.last4),
    react: createElement(CompanyBankSoloEmail, {
      organisationName: emailDisplayName(data.organisationName),
      bankName: emailDisplayName(data.bankName),
      last4: data.last4,
      appliesAt: data.at,
      cancelUrl: data.cancelUrl,
      appUrl: emailAppUrl(),
      newMember: data.newMember === true,
    }),
    tags: [{ name: "type", value: "company_bank_solo" }],
    // Per hold: a change sent back to waiting and confirmed alone again gets its own email.
    idempotencyKey: `company-bank-solo/${data.accountId}/${data.holdEndsAt}/${data.recipientId}`,
  });
}

/**
 * To the owner about a day before a solo change takes effect (FP.3; owner decision, 3 Dec 2026),
 * with the same cancel link. Once per change, hold and owner.
 */
export async function sendCompanyBankSoloReminderEmail(
  input: z.input<typeof soloSchema>,
): Promise<SendEmailResult> {
  const data = soloSchema.parse(input);
  return sendEmail({
    to: data.to,
    subject: companyBankSoloReminderSubject(data.last4),
    react: createElement(CompanyBankSoloReminderEmail, {
      organisationName: emailDisplayName(data.organisationName),
      bankName: emailDisplayName(data.bankName),
      last4: data.last4,
      appliesAt: data.at,
      cancelUrl: data.cancelUrl,
      appUrl: emailAppUrl(),
      newMember: data.newMember === true,
    }),
    tags: [{ name: "type", value: "company_bank_solo_reminder" }],
    idempotencyKey: `company-bank-solo-reminder/${data.accountId}/${data.holdEndsAt}/${data.recipientId}`,
  });
}

const approverLeftSchema = z.object({
  to: z.email(),
  departureId: z.uuid(),
  organisationName: name,
  removed: z.boolean(),
});

/**
 * To an owner or finance user who was removed or demoted, leaving the company with one approver
 * or none (FP.3, security review H2). Once per departure.
 */
export async function sendCompanyBankApproverLeftEmail(
  input: z.input<typeof approverLeftSchema>,
): Promise<SendEmailResult> {
  const data = approverLeftSchema.parse(input);
  const organisationName = emailDisplayName(data.organisationName);
  return sendEmail({
    to: data.to,
    subject: companyBankApproverLeftSubject(organisationName),
    react: createElement(CompanyBankApproverLeftEmail, {
      organisationName,
      removed: data.removed,
      appUrl: emailAppUrl(),
    }),
    tags: [{ name: "type", value: "company_bank_approver_left" }],
    idempotencyKey: `company-bank-approver-left/${data.departureId}`,
  });
}
