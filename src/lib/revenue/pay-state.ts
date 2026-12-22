import { exclusionOn, type ExclusionVersion } from "@/lib/payroll/left-out";

import type { Month } from "./costs";
import type { Figure, MarginRow } from "./margins";

/**
 * Slice 13.4 (money review M1): is a month's pay all in? Labour holds released pay and approved
 * days only, so a month that isn't over, or with a day still waiting for approval, reads low and
 * what is left over reads high, with no estimated line to say so. Every margin of such a month is
 * marked an Estimate here, wherever it is shown.
 */
export interface PayState {
  month: Month;
  /** `open`: the month isn't over. `future`: it hasn't started. */
  time: "ended" | "open" | "future";
  /** Are days waiting for approval? `unknown`: the reader can't read timesheets. */
  waiting: "yes" | "no" | "unknown";
  /** People with approved days whose pay couldn't be worked out. */
  unpriced: number;
  /** Something else is in the month, there are people to pay, and no wages at all. */
  noWages: boolean;
}

/** Wages may still grow: the month's margins are an estimate. */
export function isProvisional(s: PayState): boolean {
  return s.time !== "ended" || s.waiting === "yes" || s.unpriced > 0 || s.noWages;
}

export function payStates(input: {
  months: readonly Month[];
  thisMonth: Month;
  /** Months with a day waiting for approval; null when the reader can't read timesheets. */
  waiting: ReadonlySet<Month> | null;
  unpriced: ReadonlyMap<Month, number>;
  parts: readonly { month: Month; measure: string }[];
  /** Months with someone to pay here (`monthsWithPay`); in another, no wages is the whole answer. */
  toPay: ReadonlySet<Month>;
}): Map<Month, PayState> {
  const { months, thisMonth, waiting, unpriced, parts, toPay } = input;
  const any = new Set(parts.map((p) => p.month));
  const paid = new Set(parts.filter((p) => p.measure === "labour").map((p) => p.month));
  return new Map(
    months.map((month) => [
      month,
      {
        month,
        time: month > thisMonth ? "future" : month === thisMonth ? "open" : "ended",
        waiting: waiting === null ? "unknown" : waiting.has(month) ? "yes" : "no",
        unpriced: unpriced.get(month) ?? 0,
        noWages: toPay.has(month) && any.has(month) && !paid.has(month),
      },
    ]),
  );
}

/**
 * The months in which someone was employed and paid through payroll here on at least one day.
 * A version of "not paid through payroll" starts on the first day of a pay cycle, so the one in
 * force on a day is the one in force for that day's cycle, and a month may hold two cycles.
 */
export function monthsWithPay(
  months: readonly Month[],
  people: readonly { id: string; startDate: string; endDate: string | null }[],
  versions: readonly ExclusionVersion[],
): Set<Month> {
  const byWorker = new Map<string, ExclusionVersion[]>();
  for (const v of versions) {
    const list = byWorker.get(v.workerId);
    if (list) list.push(v);
    else byWorker.set(v.workerId, [v]);
  }
  return new Set(
    months.filter((month) =>
      people.some((p) => {
        const from = p.startDate > month ? p.startDate : month;
        // "-31" sorts after every day of the month.
        const monthEnd = `${month.slice(0, 7)}-31`;
        const to = p.endDate !== null && p.endDate < monthEnd ? p.endDate : monthEnd;
        if (from > to) return false;
        const own = byWorker.get(p.id) ?? [];
        // What applies only changes where a version starts.
        const days = [from, ...own.map((v) => v.effectiveFrom).filter((d) => d > from && d <= to)];
        return days.some((day) => !exclusionOn(own, day)?.excluded);
      }),
    ),
  );
}

/** A row's figures that rest on wages, marked as the month's pay stands. */
export function markPay(row: MarginRow, state: PayState | undefined): MarginRow {
  if (!state) return row;
  const provisional = isProvisional(state);
  if (!provisional && state.waiting !== "unknown") return row;
  const mark = (f: Figure): Figure =>
    provisional ? { ...f, estimate: true } : { ...f, approvedOnly: true };
  const { labour, overhead } = row.figures;
  return {
    ...row,
    figures: {
      ...row.figures,
      labour: mark(labour),
      // Shared by hours and holding office pay, so it moves too.
      overhead: mark(overhead),
    },
    labourMargin: mark(row.labourMargin),
    contributionMargin: mark(row.contributionMargin),
    trueMargin: mark(row.trueMargin),
  };
}

/** The one reason that matters most, as a sentence; null when the month's pay is all in. */
export function payReason(s: PayState | undefined): string | null {
  if (!s) return null;
  if (s.time === "future") return "The month hasn't started.";
  if (s.time === "open") return "The month isn't over.";
  if (s.waiting === "yes") return "Some days aren't approved yet.";
  if (s.unpriced > 0) {
    return `${s.unpriced} ${s.unpriced === 1 ? "person's" : "people's"} pay couldn't be worked out.`;
  }
  if (s.noWages) return "No pay is approved or released for it yet.";
  return null;
}

/** For a reader who can't see timesheets: what the wages are, claiming nothing about the rest. */
export const APPROVED_DAYS_ONLY =
  "Wages count approved days only. Your role can't see if any are still waiting for approval.";
