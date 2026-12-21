/**
 * Cancelling the plan (slice 11.16; owner, 21 Dec 2026: stop at the end of the paid period, no
 * refunds for part periods, confirm with the accountant). Pure: the date a cancel takes effect, the
 * state of a request, and the plain sentences the screen and the emails use. The database
 * (`cancel_subscription`) works the date out again and is the authority.
 */

import { addDays, formatDate } from "@/lib/dates";

export interface CancelFacts {
  status: string;
  trialEndsOn: string;
  periodStart: string | null;
  periodEnd: string | null;
  cycle: "monthly" | "annual";
  annualEnd: string | null;
}

/**
 * The first day without the plan if an owner cancels `today`: the trial's end during a trial, the
 * annual year's end for annual billing, the paid period's end otherwise. Null when there is nothing
 * to cancel (read-only, closed) or the paid period ends today or has ended (it is being renewed).
 */
export function cancelEffectiveDate(facts: CancelFacts, today: string): string | null {
  if (!["trialing", "active", "past_due", "grace"].includes(facts.status)) return null;
  let end: string | null;
  if (facts.periodStart === null) {
    end = facts.status === "trialing" ? facts.trialEndsOn : null;
  } else if (facts.cycle === "annual") {
    end = facts.annualEnd;
  } else {
    end = facts.periodEnd;
  }
  return end !== null && end > today ? end : null;
}

/** The last day the company keeps the plan: the day before the effective date. */
export function lastDayOfPlan(effectiveOn: string): string {
  return addDays(effectiveOn, -1);
}

/** "You keep everything until 10 Feb 2027. After that ..." (the sentence the owner confirms). */
export function keepUntilLine(effectiveOn: string): string {
  return `You keep everything until ${formatDate(lastDayOfPlan(effectiveOn))}. After that your account is read-only until you choose a plan. Nothing is deleted.`;
}

/** What happens at the end of a trial when no plan is chosen. */
export function trialEndLine(trialEndsOn: string): string {
  return `Your trial ends on ${formatDate(lastDayOfPlan(trialEndsOn))}. Then: read-only until you choose a plan. Nothing is deleted.`;
}

export const NO_REFUND_LINE =
  "No refund for part of a period: you keep the plan to the end of what you paid for.";

/** Shown beside the cancel button on monthly billing (money review H1). */
export const LAST_MONTH_WORKERS_LINE =
  "Workers are billed in arrears, so the active workers of your last month are invoiced when the plan ends, at the same rates. That invoice is due at once.";

/** The annual version (re-review L3): the months of extra workers not yet invoiced. */
export const ANNUAL_LAST_MONTH_WORKERS_LINE =
  "Workers above your committed number are billed in arrears each month, so the months not yet invoiced, the last one included, are invoiced when the plan ends, at the same rates. Those invoices are due at once.";

/** The last-month workers sentence for a billing cycle. */
export function lastMonthWorkersLine(cycle: "monthly" | "annual"): string {
  return cycle === "annual" ? ANNUAL_LAST_MONTH_WORKERS_LINE : LAST_MONTH_WORKERS_LINE;
}

/** The status words of an account whose cancel has ended. */
export const PLAN_CANCELLED_LINE = "Plan cancelled. Choose a plan to start again.";

/**
 * Why a cancel is not offered today although a plan is running: the paid period (or the trial)
 * ends today. The daily job renews it in the morning (07:30, Lagos time); cancelling after it has
 * run means the next period runs in full first, with no refund (security review L3, money review
 * L3, re-review L2).
 */
export function cancelNotTodayLine(facts: {
  periodStart: string | null;
  hasChosenPlan: boolean;
}): string {
  if (facts.periodStart !== null) {
    return "Your paid period ends today and renews this morning. You can cancel once it has renewed, but the new period then runs its full month first: no refund for it.";
  }
  return facts.hasChosenPlan
    ? "Your trial ends today and the plan you chose starts this morning. You can cancel once it has started, but its first month then runs in full: no refund for it."
    : "Your trial ends today. With no plan chosen the account becomes read-only until you choose one, so there is nothing to cancel.";
}

export type CancelState =
  | { kind: "none" }
  | { kind: "pending"; effectiveOn: string }
  | { kind: "ended"; effectiveOn: string };

/** The cancel request as the screen shows it. */
export function cancelState(row: {
  cancelRequestedAt: string | null;
  cancelEffectiveOn: string | null;
  cancelAppliedAt: string | null;
}): CancelState {
  if (!row.cancelRequestedAt || !row.cancelEffectiveOn) return { kind: "none" };
  return row.cancelAppliedAt
    ? { kind: "ended", effectiveOn: row.cancelEffectiveOn }
    : { kind: "pending", effectiveOn: row.cancelEffectiveOn };
}
