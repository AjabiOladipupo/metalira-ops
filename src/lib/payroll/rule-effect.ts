import { formatDate } from "@/lib/dates";
import { formatNaira, type Kobo } from "@/lib/money";

/**
 * "What would this rule have cost?" (slice 11.12, Phase 11 R17). Pure and isomorphic.
 *
 * The server works the company's last released regular payroll out twice with the same payroll
 * engine, once under today's rules and once with the proposed rule (`src/server/payroll/
 * rule-effect.ts`), and hands the two cost-per-worker maps here. The difference is the rule's:
 * the engine's own drift (a late approval, a correction) is on both sides and cancels. Money is
 * `bigint` kobo; text is made at the edge with `formatNaira`.
 */

/** One worker's cost to the company (pay plus employer pension, NSITF and ITF) in the run. */
export type CostByWorker = ReadonlyMap<string, Kobo>;

export interface WorkerCostChange {
  workerId: string;
  beforeKobo: Kobo;
  afterKobo: Kobo;
  deltaKobo: bigint;
}

export interface CostComparison {
  beforeTotalKobo: Kobo;
  afterTotalKobo: Kobo;
  totalDeltaKobo: bigint;
  /** Workers whose cost changes, the biggest change first (ties by worker id). */
  changed: WorkerCostChange[];
  /** Workers in the run (on either side). */
  peopleInRun: number;
}

/** Compares the two runs worker by worker. A worker on one side only counts from or to ₦0. */
export function compareCosts(before: CostByWorker, after: CostByWorker): CostComparison {
  const ids = new Set([...before.keys(), ...after.keys()]);
  const changed: WorkerCostChange[] = [];
  let beforeTotal = 0n;
  let afterTotal = 0n;
  for (const workerId of ids) {
    const b = before.get(workerId) ?? 0n;
    const a = after.get(workerId) ?? 0n;
    beforeTotal += b;
    afterTotal += a;
    if (a !== b) changed.push({ workerId, beforeKobo: b, afterKobo: a, deltaKobo: a - b });
  }
  const abs = (n: bigint) => (n < 0n ? -n : n);
  changed.sort((x, y) => {
    const d = abs(y.deltaKobo) - abs(x.deltaKobo);
    if (d !== 0n) return d > 0n ? 1 : -1;
    return x.workerId < y.workerId ? -1 : x.workerId > y.workerId ? 1 : 0;
  });
  return {
    beforeTotalKobo: beforeTotal,
    afterTotalKobo: afterTotal,
    totalDeltaKobo: afterTotal - beforeTotal,
    changed,
    peopleInRun: ids.size,
  };
}

const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

/** "20 Nov 2026 to 19 Dec 2026". */
export function periodText(period: { start: string; end: string }): string {
  return `${formatDate(period.start)} to ${formatDate(period.end)}`;
}

/**
 * The line shown before saving: "If this rule had been in force for the whole of the last
 * released payroll (period), it would have cost ₦X more (N people)." Never rounded.
 */
export function effectHeadline(
  comparison: Pick<CostComparison, "totalDeltaKobo" | "changed">,
  period: { start: string; end: string },
): string {
  const n = comparison.changed.length;
  const lead = `If this rule had been in force for the whole of the last released payroll (${periodText(period)}), it would have`;
  const delta = comparison.totalDeltaKobo;
  if (n === 0) return `${lead} cost the same. No one's pay changes.`;
  if (delta === 0n) {
    return `${lead} cost the same in total, but the pay of ${people(n)} would change.`;
  }
  const amount = formatNaira(delta < 0n ? -delta : delta);
  return `${lead} cost ${amount} ${delta < 0n ? "less" : "more"} (${people(n)}).`;
}

/** Said to anyone who can't see pay: the count may be known, the naira are not. */
export const ASK_FOR_COST = "Ask an owner, HR or Finance for the cost.";

export interface EffectRow {
  name: string;
  before: string;
  after: string;
  /** "+₦1,250.00" or "-₦300.00". */
  change: string;
}

/** What the screens show (strings only, so it crosses the server action boundary as plain data). */
export type PayRuleEffectView =
  | { kind: "no_run"; message: string }
  | { kind: "no_pay_access"; message: string }
  | { kind: "failed"; message: string }
  | {
      kind: "effect";
      headline: string;
      /** Extra sentences: what drifted, who couldn't be worked out, what wasn't counted. */
      notes: string[];
      peopleAffected: number;
      peopleInRun: number;
      /** Per-worker rows, only for roles that see pay; null for anyone else. */
      rows: EffectRow[] | null;
      /** Rows past the cap that are not listed. */
      moreRows: number;
    };

/** Under the figure: what the comparison covers (money review L3). */
export const REGULAR_ONLY_NOTE =
  "Regular payroll only (final pay and other off-cycle runs are not included).";

/** When the last run used an older rule version than today's (money review M1). */
export const EARLIER_RULES_NOTE =
  "Last payroll used an earlier version of the rules; both figures here use today's rules.";

export const NO_RELEASED_RUN =
  "No payroll has been released yet, so there is nothing to compare. The cost shows here after your first released run.";

export const NO_PAY_ACCESS = `The cost of this change is shown to owners, HR and Finance. ${ASK_FOR_COST}`;

/** The most per-worker rows listed. */
export const EFFECT_ROW_CAP = 25;

const signed = (n: bigint) => `${n < 0n ? "-" : "+"}${formatNaira(n < 0n ? -n : n)}`;

/** The view from a comparison. `names` supplies display names for pay roles; `rows` null hides them. */
export function effectView(a: {
  comparison: CostComparison;
  period: { start: string; end: string };
  names: ReadonlyMap<string, string> | null;
  notes?: readonly string[];
}): PayRuleEffectView {
  const { comparison } = a;
  const shown = a.names ? comparison.changed.slice(0, EFFECT_ROW_CAP) : [];
  return {
    kind: "effect",
    headline: effectHeadline(comparison, a.period),
    notes: [...(a.notes ?? [])],
    peopleAffected: comparison.changed.length,
    peopleInRun: comparison.peopleInRun,
    rows: a.names
      ? shown.map((c) => ({
          name: a.names?.get(c.workerId) ?? "A worker",
          before: formatNaira(c.beforeKobo),
          after: formatNaira(c.afterKobo),
          change: signed(c.deltaKobo),
        }))
      : null,
    moreRows: a.names ? Math.max(0, comparison.changed.length - shown.length) : 0,
  };
}

/**
 * The note when today's records, worked out by the engine, differ from what was released (a day
 * approved late, a correction): both sides of the comparison use today's records, so this
 * isn't the rule's doing. Null when they agree.
 */
export function driftNote(releasedKobo: Kobo, engineKobo: Kobo): string | null {
  if (releasedKobo === engineKobo) return null;
  const diff = engineKobo - releasedKobo;
  return `Today's records work out ${formatNaira(diff < 0n ? -diff : diff)} ${diff < 0n ? "less" : "more"} than the ${formatNaira(releasedKobo)} that was released (a day approved late or a correction). Both sides of this comparison use today's records, so that difference isn't caused by the rule.`;
}
