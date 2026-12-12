/**
 * The invoice reminder schedule (slice 6.8; docs/PHASE_6.md decision 21, open questions 12 and 13
 * at their defaults). Pure: the daily job (/api/cron/billing) reads each posted invoice with a
 * balance and the steps already answered, and this decides whether a reminder is due today.
 *
 * Cadence (the company's billing settings; defaults): 3 days before the due date, only when the
 * invoice's terms are 14 days or more; then 1, 7, 14 and 30 days past due; then every 30 days;
 * at most 6 reminders per invoice. On by default; never while the company has reminders off, the
 * client or the invoice is paused, or nothing is owed (settled or credited).
 *
 * Worked out on read, so a missed day never sends twice: a reminder is due when the latest step
 * on or before today has not been answered by a reminder yet (each reminder records the step it
 * answers). A job that misses days 1 and 7 sends one reminder on day 8, for step 7, not two.
 * Sends refused by a cap or failed answer nothing, so the next day's run tries again.
 */

import { addDays, formatDate } from "@/lib/dates";
import { formatNaira, type Kobo } from "@/lib/money";

import { daysPastDue } from "./ageing";

export interface ReminderPolicy {
  enabled: boolean;
  /** Days before the due date for the early reminder (0: none). */
  daysBeforeDue: number;
  /** Days past due, e.g. [1, 7, 14, 30]. */
  daysAfterDue: readonly number[];
  /** After the last of daysAfterDue, every this many days. */
  repeatDays: number;
  /** Reminders per invoice, at most. */
  cap: number;
}

export const DEFAULT_REMINDER_POLICY: ReminderPolicy = {
  enabled: true,
  daysBeforeDue: 3,
  daysAfterDue: [1, 7, 14, 30],
  repeatDays: 30,
  cap: 6,
};

/** The early reminder goes only on terms of this many days or more (decision 21). */
export const BEFORE_DUE_MIN_TERMS = 14;

export interface ReminderInvoice {
  invoiceId: string;
  clientId: string;
  outstandingKobo: Kobo;
  dueDate: string;
  termsDays: number;
  clientPaused: boolean;
  invoicePaused: boolean;
}

export type ReminderSkip = "off" | "paused" | "settled" | "cap" | "not_yet" | "answered";

export type ReminderDecision =
  { due: true; stepOn: string; ordinal: number } | { due: false; reason: ReminderSkip };

function checkPolicy(p: ReminderPolicy): void {
  const whole = (n: number, min: number, max: number) =>
    Number.isInteger(n) && n >= min && n <= max;
  if (
    !whole(p.daysBeforeDue, 0, 30) ||
    !whole(p.repeatDays, 1, 365) ||
    !whole(p.cap, 1, 12) ||
    p.daysAfterDue.length === 0 ||
    !p.daysAfterDue.every((d) => whole(d, 1, 365))
  ) {
    throw new RangeError("Not a reminder policy");
  }
}

/**
 * The schedule's steps for an invoice, oldest first, up to and including `until`. The repeats
 * after the last fixed step run on for ever, so the list stops at `until`.
 */
export function reminderSteps(
  invoice: Pick<ReminderInvoice, "dueDate" | "termsDays">,
  policy: ReminderPolicy,
  until: string,
): string[] {
  checkPolicy(policy);
  const steps = new Set<string>();
  // Never before the issue date (money review L5): only when the terms cover the days before.
  if (
    policy.daysBeforeDue > 0 &&
    invoice.termsDays >= BEFORE_DUE_MIN_TERMS &&
    policy.daysBeforeDue <= invoice.termsDays
  ) {
    steps.add(addDays(invoice.dueDate, -policy.daysBeforeDue));
  }
  const after = [...new Set(policy.daysAfterDue)].sort((a, b) => a - b);
  for (const d of after) steps.add(addDays(invoice.dueDate, d));
  let next = (after[after.length - 1] ?? 0) + policy.repeatDays;
  // A bounded loop: one step per repeat until `until` (at most a few hundred for old invoices).
  while (daysPastDue(invoice.dueDate, until) >= next) {
    steps.add(addDays(invoice.dueDate, next));
    next += policy.repeatDays;
  }
  return [...steps].filter((s) => s <= until).sort();
}

/**
 * Whether a reminder is due today for this invoice, given the steps already answered (sent,
 * sending or recorded) and the company's policy. `today` is the company's calendar day.
 */
export function remindersDue(
  invoice: ReminderInvoice,
  answered: readonly string[],
  today: string,
  policy: ReminderPolicy,
): ReminderDecision {
  checkPolicy(policy);
  if (!policy.enabled) return { due: false, reason: "off" };
  if (invoice.outstandingKobo <= 0n) return { due: false, reason: "settled" };
  if (invoice.clientPaused || invoice.invoicePaused) return { due: false, reason: "paused" };
  if (answered.length >= policy.cap) return { due: false, reason: "cap" };
  const steps = reminderSteps(invoice, policy, today);
  const latest = steps[steps.length - 1];
  if (latest === undefined) return { due: false, reason: "not_yet" };
  if (answered.some((s) => s >= latest)) return { due: false, reason: "answered" };
  return { due: true, stepOn: latest, ordinal: answered.length + 1 };
}

export interface DueReminderItem {
  invoiceId: string;
  clientId: string;
  stepOn: string;
}

/**
 * One reminder email per client a day (decision 21: never more than one email per contact a day;
 * a client's overdue invoices go in one reminder), oldest due first, at most `perEmail` invoices.
 */
export function groupByClient<T extends DueReminderItem & { dueDate: string; number: string }>(
  items: readonly T[],
  perEmail = 20,
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const list = groups.get(item.clientId) ?? [];
    list.push(item);
    groups.set(item.clientId, list);
  }
  for (const [client, list] of groups) {
    list.sort((a, b) =>
      a.dueDate === b.dueDate ? a.number.localeCompare(b.number) : a.dueDate < b.dueDate ? -1 : 1,
    );
    groups.set(client, list.slice(0, perEmail));
  }
  return groups;
}

// ---------------------------------------------------------------------------
// Wording (open question 13, the default)
// ---------------------------------------------------------------------------

export interface ReminderLineInput {
  number: string;
  outstandingKobo: Kobo;
  totalKobo: Kobo;
  dueDate: string;
}

/**
 * "INV-0412 for ₦642,312.50 was due on 30 Nov 2026." A part-paid invoice states the balance:
 * "INV-0413 for ₦249,350.00 (still owed of ₦449,350.00 invoiced) was due on 30 Nov 2026."
 */
export function reminderLine(item: ReminderLineInput, today: string): string {
  const days = daysPastDue(item.dueDate, today);
  const amount =
    item.outstandingKobo < item.totalKobo
      ? `${formatNaira(item.outstandingKobo)} (still owed of ${formatNaira(item.totalKobo)} invoiced)`
      : formatNaira(item.outstandingKobo);
  const when =
    days > 0
      ? `was due on ${formatDate(item.dueDate)}`
      : days === 0
        ? `is due today, ${formatDate(item.dueDate)}`
        : `is due on ${formatDate(item.dueDate)}`;
  return `${item.number} for ${amount} ${when}.`;
}

export interface ReminderBank {
  bankName: string;
  accountName: string;
  accountNumber: string;
}

/**
 * "Otherwise please pay into GTBank 0123454410 (Adebayo Facility Services Ltd) with INV-0412 as
 * the narration." Several invoices: "with each invoice's number as the narration".
 */
export function reminderPayLine(bank: ReminderBank, numbers: readonly string[]): string {
  const narration =
    numbers.length === 1
      ? `${numbers[0]} as the narration`
      : `each invoice's number (${numbers.join(", ")}) as the narration of its transfer`;
  return `please pay into ${bank.bankName} ${bank.accountNumber} (${bank.accountName}) with ${narration}.`;
}

/**
 * Slice 9.5: the pay line when the account is withheld (not verified once verification is
 * required): the client asks the company for the account.
 */
export function reminderWithheldPayLine(companyName: string, numbers: readonly string[]): string {
  const narration =
    numbers.length === 1
      ? `${numbers[0]} as the narration`
      : `each invoice's number (${numbers.join(", ")}) as the narration of its transfer`;
  return `please contact ${companyName} for the account to pay into, and use ${narration}.`;
}

/** The email's subject: "Adebayo Facility Services: payment reminder for INV-0413". */
export function reminderSubject(companyName: string | null, numbers: readonly string[]): string {
  const what = numbers.length === 1 ? (numbers[0] ?? "your invoice") : `${numbers.length} invoices`;
  return companyName
    ? `${companyName}: payment reminder for ${what}`
    : `Payment reminder for ${what}`;
}
