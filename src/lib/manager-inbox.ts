import type { TodayKey } from "@/lib/home/today";

/** The manager inbox (slice 4.1b): pure ordering and wording, no I/O. */

/** The Home rows the inbox lists item by item; every other Home row shows as a count with its button. */
export const INBOX_KEYS = [
  "pay_runs",
  "bank_changes",
  "company_bank",
  "timesheets",
  "leave",
  "shift_swaps",
  "expense_claims",
  "purchases",
  "extra_approvals",
] as const satisfies readonly TodayKey[];
export type InboxKey = (typeof INBOX_KEYS)[number];

export function isInboxKey(key: TodayKey): key is InboxKey {
  return (INBOX_KEYS as readonly TodayKey[]).includes(key);
}

export const INBOX_KIND_LABEL: Record<InboxKey, string> = {
  pay_runs: "Pay run",
  bank_changes: "Bank details",
  company_bank: "Company bank account",
  timesheets: "Hours",
  leave: "Leave",
  shift_swaps: "Shift request",
  expense_claims: "Expense claim",
  purchases: "Purchase request",
  extra_approvals: "Extra approval",
};

/** At most this many of one kind, the oldest; the rest are counted, with a link to their page. */
export const INBOX_PER_KIND = 25;

/** Oldest first. `since` is a date or a timestamp; a tie keeps the order given. */
export function oldestFirst<T extends { since: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => Date.parse(a.since) - Date.parse(b.since));
}
