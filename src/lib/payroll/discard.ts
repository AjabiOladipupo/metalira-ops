/**
 * Slice PR.1 (owner, 13 Dec 2026: "Discard them too"): what happens to each adjustment on a
 * regular draft that is discarded. Pure.
 *
 * Every adjustment row on the draft is deleted with it. The next run of the period brings back
 * only what comes from standing records, as create_payroll_run always has:
 * - the next instalment of a recurring series whose earlier instalment a posted run of an earlier
 *   period paid ("comes back");
 * - the items of the period's reversed run, copied again ("comes back").
 * Review L1: only under create_payroll_run's own conditions. The worker is employed in the period,
 * the series has no set-off on a standing run (the rest is on the final pay), and the item isn't
 * moved to (or already paid by) the worker's final-pay or missed-worker run of the period
 * (private.payroll_adjustments_to_off_cycle). Otherwise it "won't come back", with the reason.
 * Everything else was added on this draft (one-off bonuses and deductions, corrections, a
 * recurring item first added here, an instalment carried by hand) and is added again by hand
 * ("add again").
 */

export type DiscardFate = "comes_back" | "add_again" | "wont_come_back";

/** Why a standing item won't come back on the period's next run. */
export type NotBackReason = "worker_left" | "final_pay" | "off_cycle";

export const NOT_BACK_TEXT: Record<NotBackReason, string> = {
  worker_left: "worker left",
  final_pay: "paid on the final pay",
  off_cycle: "paid on the off-cycle run",
};

export interface DiscardedAdjustment {
  id: string;
  workerName: string;
  kind: "earning" | "deduction";
  label: string;
  amountKobo: bigint;
  instalmentNumber: number;
  instalmentCount: number;
  /** The period's reversed run holds the same series and instalment (copied at creation). */
  fromReversedRun: boolean;
  /** The series' instalment before this one is on a posted run of an earlier period. */
  previousInstalmentPosted: boolean;
  /** Employed on some day of the period (start on or before its end, no end before its start). */
  employedInPeriod: boolean;
  /** The series has a set-off on a standing run (not reversed, not discarded, not a reversal). */
  seriesSetOff: boolean;
  /**
   * The worker's latest final-pay or missed-worker run of the period (not discarded, not
   * reversed), or null.
   */
  offCycle: { reason: "final_pay" | "missed_worker"; status: string } | null;
}

export interface Fate {
  fate: DiscardFate;
  reason?: NotBackReason;
}

export function discardFate(a: DiscardedAdjustment): Fate {
  const standing = a.fromReversedRun || (a.instalmentNumber > 1 && a.previousInstalmentPosted);
  if (!standing) return { fate: "add_again" };
  if (!a.employedInPeriod) return { fate: "wont_come_back", reason: "worker_left" };
  if (a.seriesSetOff) return { fate: "wont_come_back", reason: "final_pay" };
  const oc = a.offCycle;
  if (oc) {
    const why: NotBackReason = oc.reason === "final_pay" ? "final_pay" : "off_cycle";
    // Moved to the off-cycle draft (a one-off, or a later instalment onto a final pay).
    if (
      oc.status === "draft" &&
      (a.instalmentCount === 1 || (oc.reason === "final_pay" && a.instalmentNumber > 1))
    ) {
      return { fate: "wont_come_back", reason: why };
    }
    // Not carried: the posted off-cycle run already paid the worker's period.
    if ((oc.status === "approved" || oc.status === "released") && a.instalmentNumber > 1) {
      return { fate: "wont_come_back", reason: why };
    }
  }
  return { fate: "comes_back" };
}

export interface DiscardSummary {
  comesBack: DiscardedAdjustment[];
  addAgain: DiscardedAdjustment[];
  notBack: { item: DiscardedAdjustment; reason: NotBackReason }[];
}

export function summariseDiscard(list: readonly DiscardedAdjustment[]): DiscardSummary {
  const out: DiscardSummary = { comesBack: [], addAgain: [], notBack: [] };
  for (const a of list) {
    const f = discardFate(a);
    if (f.fate === "comes_back") out.comesBack.push(a);
    else if (f.fate === "add_again") out.addAgain.push(a);
    else out.notBack.push({ item: a, reason: f.reason ?? "worker_left" });
  }
  return out;
}

const describe = (a: DiscardedAdjustment) =>
  `${a.label} · ${a.workerName}${
    a.instalmentCount > 1 ? ` (instalment ${a.instalmentNumber} of ${a.instalmentCount})` : ""
  }`;

function rows(
  items: readonly { prefix: string; a: DiscardedAdjustment }[],
  amount: (a: DiscardedAdjustment) => string,
): { label: string; after: string }[] {
  const seen = new Map<string, number>();
  return items.map(({ prefix, a }) => {
    const base = `${prefix}: ${describe(a)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return {
      label: n === 1 ? base : `${base} (${n})`,
      after: `${a.kind === "deduction" ? "−" : ""}${amount(a)}`,
    };
  });
}

/**
 * Each adjustment to add again, as a preview row: "Add again: Christmas bonus · Musa Ibrahim
 * (instalment 1 of 3)" with its amount (formatted by the caller), labels made unique.
 */
export function addAgainRows(
  list: readonly DiscardedAdjustment[],
  amount: (a: DiscardedAdjustment) => string,
): { label: string; after: string }[] {
  return rows(
    list.map((a) => ({ prefix: "Add again", a })),
    amount,
  );
}

/** "Won't come back (paid on the final pay): Loan repayment · Musa Ibrahim (instalment 2 of 3)". */
export function notBackRows(
  list: DiscardSummary["notBack"],
  amount: (a: DiscardedAdjustment) => string,
): { label: string; after: string }[] {
  return rows(
    list.map(({ item, reason }) => ({
      prefix: `Won't come back (${NOT_BACK_TEXT[reason]})`,
      a: item,
    })),
    amount,
  );
}
