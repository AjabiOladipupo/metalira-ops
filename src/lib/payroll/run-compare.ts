import type { Kobo } from "@/lib/money";
import { runMonth } from "@/lib/payroll/run-format";

/**
 * Slice 13.2 (docs/PHASE_13.md): a monthly run against the last released monthly run, for the
 * person approving it. Pure, in kobo. The three groups account for the whole difference:
 * joined, less gone, plus every change in someone's net pay.
 */

export interface RunSide {
  /** Net pay by person. */
  net: ReadonlyMap<string, Kobo>;
  /** The run's own stored net total. */
  netTotalKobo: Kobo;
}

export interface NetChange {
  workerId: string;
  beforeKobo: Kobo;
  afterKobo: Kobo;
  changeKobo: Kobo;
}

export interface RunComparison {
  beforeKobo: Kobo;
  afterKobo: Kobo;
  changeKobo: Kobo;
  peopleBefore: number;
  peopleAfter: number;
  joined: { workerId: string; netKobo: Kobo }[];
  gone: { workerId: string; netKobo: Kobo }[];
  changed: NetChange[];
  joinedKobo: Kobo;
  goneKobo: Kobo;
  changedKobo: Kobo;
  unchanged: number;
}

const size = (k: Kobo) => (k < 0n ? -k : k);
const largestFirst = (a: Kobo, b: Kobo) => (size(a) === size(b) ? 0 : size(a) > size(b) ? -1 : 1);
const add = (list: readonly Kobo[]) => list.reduce((sum, k) => sum + k, 0n);

/** Throws when either side's payslips don't add up to its run's total: never a wrong comparison. */
export function compareRuns(before: RunSide, after: RunSide): RunComparison {
  for (const side of [before, after]) {
    if (add([...side.net.values()]) !== side.netTotalKobo) {
      throw new Error("The payslips read don't add up to the run's net pay");
    }
  }
  const joined = [...after.net]
    .filter(([id]) => !before.net.has(id))
    .map(([workerId, netKobo]) => ({ workerId, netKobo }))
    .sort((a, b) => largestFirst(a.netKobo, b.netKobo));
  const gone = [...before.net]
    .filter(([id]) => !after.net.has(id))
    .map(([workerId, netKobo]) => ({ workerId, netKobo }))
    .sort((a, b) => largestFirst(a.netKobo, b.netKobo));
  const changed: NetChange[] = [];
  let unchanged = 0;
  for (const [workerId, afterKobo] of after.net) {
    const beforeKobo = before.net.get(workerId);
    if (beforeKobo === undefined) continue;
    if (beforeKobo === afterKobo) unchanged += 1;
    else changed.push({ workerId, beforeKobo, afterKobo, changeKobo: afterKobo - beforeKobo });
  }
  changed.sort((a, b) => largestFirst(a.changeKobo, b.changeKobo));
  return {
    beforeKobo: before.netTotalKobo,
    afterKobo: after.netTotalKobo,
    changeKobo: after.netTotalKobo - before.netTotalKobo,
    peopleBefore: before.net.size,
    peopleAfter: after.net.size,
    joined,
    gone,
    changed,
    joinedKobo: add(joined.map((j) => j.netKobo)),
    goneKobo: add(gone.map((g) => g.netKobo)),
    changedKobo: add(changed.map((c) => c.changeKobo)),
    unchanged,
  };
}

/** "November 2026 is approved but not released, so it isn't used here." */
export function skippedText(periodEnds: readonly string[]): string {
  const months = periodEnds.map(runMonth);
  if (months.length === 1) {
    return `${months[0]} is approved but not released, so it isn't used here.`;
  }
  const list = `${months.slice(0, -1).join(", ")} and ${months[months.length - 1]}`;
  return `${list} are approved but not released, so they aren't used here.`;
}
