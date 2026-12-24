/**
 * Slice AP.4: the features an owner admin can pause for one company or for every company
 * (private.platform_feature_names(), migration 20261213130000_admin_platform). Each is refused in
 * the database at an existing choke point with MLFK1 and the customer's sentence "... paused by
 * Metalira support". Payroll (final pay and reversals included) and a company's own data export
 * are never on this list: a customer always gets paid people and their own data.
 */

export const PLATFORM_FEATURES = [
  "lira",
  "worker_lira",
  "client_emails",
  "payment_reminders",
  "imports",
  "self_onboarding",
  "chat",
  "job_offers",
] as const;
export type PlatformFeature = (typeof PLATFORM_FEATURES)[number];

export function isPlatformFeature(value: unknown): value is PlatformFeature {
  return typeof value === "string" && (PLATFORM_FEATURES as readonly string[]).includes(value);
}

export const FEATURE_LABELS: Record<PlatformFeature, string> = {
  lira: "Lira",
  worker_lira: "Lira in the worker app",
  client_emails: "Emails to clients",
  payment_reminders: "Payment reminders",
  imports: "Employee file imports",
  self_onboarding: "Self-onboarding",
  chat: "Team chat",
  job_offers: "Job offers by email",
};

/** What pausing does (docs/ADMIN_PORTAL.md "What AP.4 built"). */
export const FEATURE_EFFECTS: Record<PlatformFeature, string> = {
  lira: "Managers and supervisors can't ask Lira or confirm its cards. Nothing else changes.",
  worker_lira: "Workers can't ask Lira in the worker app or confirm its cards.",
  client_emails:
    "No invoice, credit note, receipt, reminder or contract welcome email goes to clients. Invoices still post. Receipts made while paused are recorded as not emailed and never go later: send one again by hand once resumed.",
  payment_reminders:
    "No automatic payment reminder goes. Invoices, receipts and credit notes still email.",
  imports:
    "No new employee file upload and no import commit. People can still be added one by one.",
  self_onboarding:
    "No new self-onboarding invite or details link, no resend and no submission. Invites and links already sent stay open until resumed.",
  chat: "Nobody can open, read or send in team chat, and no owner can turn it on. Messages already sent are kept.",
  job_offers:
    "No new job offer and no new link for one, and no emailed offer opens or can be answered. Nothing is deleted.",
};

/** The customer's sentence when a paused feature refuses (MLFK1). */
export const FEATURE_PAUSED_MESSAGE =
  "Paused by Metalira support. Contact Metalira support for more.";
