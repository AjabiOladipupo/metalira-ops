/**
 * Slice AP.2: plain words for the admin portal's overview and customer pages. Isomorphic.
 */

export const SUBSCRIPTION_STATUS_LABELS: Record<string, string> = {
  trialing: "Trial",
  trial_ending: "Trial ending in 7 days",
  active: "Paying",
  past_due: "Payment due today",
  grace: "Overdue, in grace",
  read_only: "Read-only",
  cancelled: "Closing",
  closing: "Closing",
  // Slice AP.3: list filters.
  suspended: "Suspended by Metalira",
  banned: "Banned",
  test: "Test accounts",
};

export function subscriptionStatusLabel(status: string | null, closing = false): string {
  if (closing) return "Closing";
  if (!status) return "No subscription";
  return SUBSCRIPTION_STATUS_LABELS[status] ?? status;
}

export const PLAN_NAMES: Record<string, string> = {
  services: "Services",
  workforce: "Workforce",
  operations: "Operations",
  complete: "Complete",
};

export function planName(code: string | null): string {
  if (!code) return "None";
  return PLAN_NAMES[code] ?? code;
}

export const BUSINESS_TYPE_LABELS: Record<string, string> = {
  workforce: "Workforce",
  services: "Services",
};

export const PAYROLL_RUN_STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  review: "In review",
  approved: "Approved",
  released: "Released",
  reversed: "Reversed",
};

export const CLIENT_INVOICE_LABELS: Record<string, string> = {
  draft: "Draft",
  posted: "Posted",
  discarded: "Discarded",
};

export const SUBSCRIPTION_INVOICE_KIND_LABELS: Record<string, string> = {
  subscription: "Subscription",
  extra_workers: "Workers (above commitment, or last month)",
  lira_pack: "Lira pack",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Dec 2026" for "2026-12-01". */
export function adminMonthLabel(iso: string): string {
  return `${MONTHS[Number(iso.slice(5, 7)) - 1] ?? ""} ${iso.slice(0, 4)}`;
}

/** "7 Dec" for a week starting "2026-12-07". */
export function adminWeekLabel(iso: string): string {
  return `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1] ?? ""}`;
}

/** A bar's width in whole percent of the largest value (0 when all are 0). Counts only. */
export function barPercent(value: number, max: number): number {
  if (max <= 0 || value <= 0) return 0;
  return Math.max(2, Math.round((value * 100) / max));
}
