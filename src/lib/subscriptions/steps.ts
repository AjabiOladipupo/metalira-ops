/**
 * What the daily job does next for one subscription (slice 9.4). Pure: the job reads the row,
 * asks this for one step, counts workers, prices, writes, and asks again until nothing is due.
 *
 * - Trial: nothing until it ends. At its end, with a plan chosen, the first paid period starts
 *   on the trial's last day (or on the day the plan was chosen, if later); without a choice,
 *   nothing starts and the status goes read-only (the database decides that).
 * - Monthly: when a period ends, the next starts; its invoice has the company fee for the period
 *   ahead and the active workers of the period that ended (none after the trial).
 * - Annual: the year's invoice when a year starts; at the end of each month inside it, workers
 *   above the commitment are billed for that month (an extra-workers invoice); a plan or cycle
 *   chosen during the year applies when the year ends.
 * - A choice applies from the next period; nothing is prorated or refunded.
 * - A pending cancel (slice 11.16) starts no period and raises no subscription invoice at or after
 *   its effective date (`nextSubscriptionStep` returns null for such a step). `nextCancelStep` says
 *   when the subscription ends instead: at the effective date, once the invoices for what the
 *   company already used are made: an annual plan's last month of extra workers, and on monthly
 *   billing a final invoice for the period that is ending (workers are billed in arrears, so with
 *   no next invoice the last month's active workers would never be charged).
 */

import { addMonthsClamped, periodLabel } from "./periods";
import type { BillingCycle, PlanCode } from "./plans";

export interface SubscriptionRow {
  planCode: PlanCode;
  cycle: BillingCycle;
  committedWorkers: number | null;
  chosenPlanCode: PlanCode | null;
  chosenCycle: BillingCycle | null;
  chosenCommittedWorkers: number | null;
  /** Lagos date the choice was made. */
  chosenOn: string | null;
  trialEndsOn: string;
  billingAnchor: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  annualStart: string | null;
  annualEnd: string | null;
  closed: boolean;
  /**
   * The effective date of a pending cancel request (slice 11.16): the first day without the plan.
   * Null or left out when nothing is pending (including a cancel that was already applied).
   */
  cancelEffectiveOn?: string | null;
}

export type InvoiceToIssue =
  | {
      kind: "subscription";
      cycle: "monthly";
      periodStart: string;
      periodEnd: string;
      /** The period whose active workers go on it (null after the trial), at that period's plan. */
      workersFor: { start: string; end: string; planCode: PlanCode } | null;
      label: string;
    }
  | {
      kind: "subscription";
      cycle: "annual";
      periodStart: string;
      periodEnd: string;
      committedWorkers: number;
      /** A monthly period that just ended before the year began: its workers in arrears. */
      workersFor: { start: string; end: string; planCode: PlanCode } | null;
      label: string;
    }
  | {
      kind: "extra_workers";
      cycle: BillingCycle;
      periodStart: string;
      periodEnd: string;
      committedWorkers: number;
      label: string;
      /**
       * Slice 11.16: the last month of a cancelled monthly plan. Workers are billed in arrears, so
       * the period that is ending has no later invoice to carry them; this one does (committed 0,
       * the same bands as the arrears lines of any monthly invoice).
       */
      final?: true;
    };

export interface Step {
  expectedPeriodStart: string | null;
  anchor: string;
  periodStart: string;
  periodEnd: string;
  planCode: PlanCode;
  cycle: BillingCycle;
  committedWorkers: number | null;
  annualStart: string | null;
  annualEnd: string | null;
  /** Billed with the plan of the period they belong to. */
  invoices: { planCode: PlanCode; invoice: InvoiceToIssue }[];
}

/** The next period end after `start` on an anchor's month grid. */
function nextEnd(anchor: string, start: string): string {
  for (let n = 1; n < 1200; n += 1) {
    const end = addMonthsClamped(anchor, n);
    if (end > start) return end;
  }
  throw new RangeError("nextEnd: no period end found");
}

function monthsAhead(anchor: string, start: string, months: number): string {
  // The anchor month index of `start`, then `months` more on the same grid.
  for (let n = 0; n < 1200; n += 1) {
    if (addMonthsClamped(anchor, n) >= start) return addMonthsClamped(anchor, n + months);
  }
  throw new RangeError("monthsAhead: start is not on the grid");
}

/**
 * The next step due on `today`, or null when nothing is due. With a pending cancel, a step that
 * would start a period on or after the effective date is not a step (nothing is invoiced).
 */
export function nextSubscriptionStep(row: SubscriptionRow, today: string): Step | null {
  const step = nextStepIgnoringCancel(row, today);
  if (step && row.cancelEffectiveOn && step.periodStart >= row.cancelEffectiveOn) return null;
  return step;
}

export interface CancelStep {
  /** The period the server read, so two runs never both end it (null during a trial). */
  expectedPeriodStart: string | null;
  /** Invoices for what the company already used inside the paid period. */
  invoices: Step["invoices"];
}

/**
 * Whether a pending cancel ends the subscription today: during a trial, at its end; in a paid
 * plan, once the effective date has come (`today >= cancelEffectiveOn`, even if the period on the
 * row is behind: a stale period still ends, defence in depth). Only invoices for use inside the
 * paid period are made, never the next period's subscription invoice:
 * - annual: the extra workers of each month not yet invoiced, up to the year's end;
 * - monthly: one final `extra_workers` invoice for the period that is ending, priced like the
 *   arrears lines of any monthly invoice (Claude default under the owner's delegation, to confirm
 *   with the accountant: the last month's per-worker charge is invoiced after a cancel). It is
 *   made before the cancel applies and stays open, so the company is read-only until it is paid.
 *   No empty invoice: the job makes none for zero workers.
 */
export function nextCancelStep(row: SubscriptionRow, today: string): CancelStep | null {
  if (row.closed || !row.cancelEffectiveOn) return null;
  if (row.periodStart === null || row.periodEnd === null || row.billingAnchor === null) {
    return today >= row.cancelEffectiveOn ? { expectedPeriodStart: null, invoices: [] } : null;
  }
  if (today < row.cancelEffectiveOn) return null;
  const invoices: Step["invoices"] = [];
  let start = row.periodStart;
  let end = row.periodEnd;
  for (let n = 0; n < 14; n += 1) {
    invoices.push({
      planCode: row.planCode,
      invoice: {
        kind: "extra_workers",
        cycle: row.cycle,
        periodStart: start,
        periodEnd: end,
        committedWorkers: row.cycle === "annual" ? (row.committedWorkers ?? 0) : 0,
        label: periodLabel(start, end),
        ...(row.cycle === "monthly" ? { final: true as const } : {}),
      },
    });
    // A monthly period cannot roll while a cancel is pending: one final invoice, even from a
    // stale row (re-review L5). Annual: the months not yet invoiced, up to the year's end.
    if (row.cycle === "monthly" || end >= row.cancelEffectiveOn) break;
    start = end;
    end = nextEnd(row.billingAnchor, start);
  }
  return { expectedPeriodStart: row.periodStart, invoices };
}

function nextStepIgnoringCancel(row: SubscriptionRow, today: string): Step | null {
  if (row.closed) return null;

  if (row.periodStart === null || row.periodEnd === null || row.billingAnchor === null) {
    if (today < row.trialEndsOn) return null;
    if (!row.chosenPlanCode || !row.chosenCycle) return null;
    const anchor = row.chosenOn && row.chosenOn > row.trialEndsOn ? row.chosenOn : row.trialEndsOn;
    const periodStart = anchor;
    const periodEnd = addMonthsClamped(anchor, 1);
    if (row.chosenCycle === "annual") {
      const committed = row.chosenCommittedWorkers ?? 0;
      const annualEnd = addMonthsClamped(anchor, 12);
      return {
        expectedPeriodStart: null,
        anchor,
        periodStart,
        periodEnd,
        planCode: row.chosenPlanCode,
        cycle: "annual",
        committedWorkers: committed,
        annualStart: anchor,
        annualEnd,
        invoices: [
          {
            planCode: row.chosenPlanCode,
            invoice: {
              kind: "subscription",
              cycle: "annual",
              periodStart: anchor,
              periodEnd: annualEnd,
              committedWorkers: committed,
              workersFor: null,
              label: periodLabel(anchor, annualEnd),
            },
          },
        ],
      };
    }
    return {
      expectedPeriodStart: null,
      anchor,
      periodStart,
      periodEnd,
      planCode: row.chosenPlanCode,
      cycle: "monthly",
      committedWorkers: null,
      annualStart: null,
      annualEnd: null,
      invoices: [
        {
          planCode: row.chosenPlanCode,
          invoice: {
            kind: "subscription",
            cycle: "monthly",
            periodStart,
            periodEnd,
            workersFor: null,
            label: periodLabel(periodStart, periodEnd),
          },
        },
      ],
    };
  }

  if (today < row.periodEnd) return null;

  const anchor = row.billingAnchor;
  const ended = { start: row.periodStart, end: row.periodEnd };
  const newStart = row.periodEnd;
  const newEnd = nextEnd(anchor, newStart);
  const invoices: Step["invoices"] = [];

  // Inside an annual year that goes on: keep the plan, bill extra workers of the month ended.
  const yearGoesOn = row.cycle === "annual" && row.annualEnd !== null && newStart < row.annualEnd;
  if (row.cycle === "annual") {
    invoices.push({
      planCode: row.planCode,
      invoice: {
        kind: "extra_workers",
        cycle: "annual",
        periodStart: ended.start,
        periodEnd: ended.end,
        committedWorkers: row.committedWorkers ?? 0,
        label: periodLabel(ended.start, ended.end),
      },
    });
  }
  if (yearGoesOn) {
    return {
      expectedPeriodStart: row.periodStart,
      anchor,
      periodStart: newStart,
      periodEnd: newEnd,
      planCode: row.planCode,
      cycle: "annual",
      committedWorkers: row.committedWorkers,
      annualStart: row.annualStart,
      annualEnd: row.annualEnd,
      invoices,
    };
  }

  const planCode = row.chosenPlanCode ?? row.planCode;
  const cycle = row.chosenCycle ?? row.cycle;
  const committed =
    cycle === "annual"
      ? ((row.chosenCycle === "annual" ? row.chosenCommittedWorkers : row.committedWorkers) ?? 0)
      : null;
  // The month that ended was billed monthly: its workers go on the next invoice, in arrears, at
  // that month's plan.
  const monthlyWorkers = row.cycle === "monthly" ? { ...ended, planCode: row.planCode } : null;

  if (cycle === "annual") {
    const annualEnd = monthsAhead(anchor, newStart, 12);
    invoices.push({
      planCode,
      invoice: {
        kind: "subscription",
        cycle: "annual",
        periodStart: newStart,
        periodEnd: annualEnd,
        committedWorkers: committed ?? 0,
        workersFor: monthlyWorkers,
        label: periodLabel(newStart, annualEnd),
      },
    });
    return {
      expectedPeriodStart: row.periodStart,
      anchor,
      periodStart: newStart,
      periodEnd: newEnd,
      planCode,
      cycle,
      committedWorkers: committed,
      annualStart: newStart,
      annualEnd,
      invoices,
    };
  }

  invoices.push({
    planCode,
    invoice: {
      kind: "subscription",
      cycle: "monthly",
      periodStart: newStart,
      periodEnd: newEnd,
      workersFor: monthlyWorkers,
      label: periodLabel(newStart, newEnd),
    },
  });
  return {
    expectedPeriodStart: row.periodStart,
    anchor,
    periodStart: newStart,
    periodEnd: newEnd,
    planCode,
    cycle,
    committedWorkers: null,
    annualStart: null,
    annualEnd: null,
    invoices,
  };
}
