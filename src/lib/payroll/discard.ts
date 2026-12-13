/**
 * Slice PR.1 (owner, 13 Dec 2026: "Discard them too"): what happens to each adjustment on a
 * regular draft that is discarded. Pure.
 *
 * Every adjustment row on the draft is deleted with it. The next run of the period brings back
 * only what comes from standing records, as create_payroll_run always has:
 * - the next instalment of a recurring series whose earlier instalment a posted run of an earlier
 *   period paid ("comes back");
 * - the items of the period's reversed run, copied again ("comes back").
 * Everything else was added on this draft (one-off bonuses and deductions, corrections, a
 * recurring item first added here, an instalment carried by hand) and is added again by hand
 * ("add again").
 */

export type DiscardFate = "comes_back" | "add_again";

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
}

export function discardFate(a: DiscardedAdjustment): DiscardFate {
  if (a.fromReversedRun) return "comes_back";
  if (a.instalmentNumber > 1 && a.previousInstalmentPosted) return "comes_back";
  return "add_again";
}

export interface DiscardSummary {
  comesBack: DiscardedAdjustment[];
  addAgain: DiscardedAdjustment[];
}

export function summariseDiscard(list: readonly DiscardedAdjustment[]): DiscardSummary {
  const comesBack: DiscardedAdjustment[] = [];
  const addAgain: DiscardedAdjustment[] = [];
  for (const a of list) (discardFate(a) === "comes_back" ? comesBack : addAgain).push(a);
  return { comesBack, addAgain };
}

/**
 * Each adjustment to add again, as a preview row: "Add again: Christmas bonus · Musa Ibrahim
 * (instalment 1 of 3)" with its amount (formatted by the caller), labels made unique.
 */
export function addAgainRows(
  list: readonly DiscardedAdjustment[],
  amount: (a: DiscardedAdjustment) => string,
): { label: string; after: string }[] {
  const seen = new Map<string, number>();
  return list.map((a) => {
    const series =
      a.instalmentCount > 1 ? ` (instalment ${a.instalmentNumber} of ${a.instalmentCount})` : "";
    const base = `Add again: ${a.label} · ${a.workerName}${series}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return {
      label: n === 1 ? base : `${base} (${n})`,
      after: `${a.kind === "deduction" ? "−" : ""}${amount(a)}`,
    };
  });
}
