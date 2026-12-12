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
      cycle: "annual";
      periodStart: string;
      periodEnd: string;
      committedWorkers: number;
      label: string;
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

/** The next step due on `today`, or null when nothing is due. */
export function nextSubscriptionStep(row: SubscriptionRow, today: string): Step | null {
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
