/**
 * Pay staff dashboard (slice 13.9, docs/PHASE_13.md "13.9"): pure sums over payslips. Money stays
 * bigint kobo. Total pay is gross; take-home, PAYE and pension sit beside it, and every card, chart
 * and row is a sum of the same payslips.
 */
import { departmentPaths, isInDepartment, pathLabel, type DepartmentNode } from "@/lib/departments";
import { formatNaira, formatNairaShort, roundHalfUp, type Kobo } from "@/lib/money";
import { NONE } from "@/lib/people-filters";
import { addMonths, monthLabel, type Month } from "@/lib/revenue/costs";

import type { OffCycleReason, RunStatusName } from "./run-format";

export const AMOUNTS = [
  "gross",
  "paye",
  "pensionEmployee",
  "pensionEmployer",
  "nhf",
  "otherDeductions",
  "net",
  "nsitf",
  "itf",
  "employerCost",
] as const;
export type Amount = (typeof AMOUNTS)[number];
export type Amounts = Record<Amount, Kobo>;

export interface DashboardRun {
  id: string;
  kind: string;
  status: RunStatusName;
  reversesRunId: string | null;
  periodEnd: string;
  payDate: string;
  offCycleReason: OffCycleReason | null;
  discardedAt: string | null;
  calculatedAt: string | null;
  needsRecalculation: boolean;
}

export interface DashboardSlip {
  runId: string;
  workerId: string;
  amounts: Amounts;
}

/** The month a run belongs to: the one its pay period ends in, as its name says. */
export const monthOfRun = (run: Pick<DashboardRun, "periodEnd">): Month =>
  `${run.periodEnd.slice(0, 7)}-01`;

/**
 * How a run counts. Null: not at all (discarded, not worked out, a reversal, or the run it
 * reversed: the two cancel out, and only a run whose money never went can be reversed).
 */
export function howCounted(run: DashboardRun): "final" | "estimate" | null {
  if (run.kind === "reversal" || run.status === "reversed" || run.discardedAt !== null) return null;
  if (run.status === "released") return "final";
  return run.calculatedAt === null ? null : "estimate";
}

export interface PayRow {
  /** A month, a department id, or `NONE`. */
  key: string;
  amounts: Amounts;
  /** Different people with take-home above zero, each once. */
  people: number;
  /** People whose payslips come to no take-home. */
  nothingToTake: number;
  payslips: number;
}

/** What is still open in a month, so nothing unfinished reads as final. */
export type MonthGap =
  /** Its main (monthly) run isn't counted: not prepared, or not worked out yet. */
  | { kind: "no_main_run"; prepared: boolean }
  /** A counted run that isn't released. */
  | { kind: "not_released"; run: DashboardRun; reversalWaiting: boolean };

export interface PayMonth extends PayRow {
  /** Runs that count in it. */
  runs: number;
  /** Main (monthly) runs that count in it: two when the pay calendar moved, usually one. */
  mainRuns: number;
  /** A counted run isn't released, or the main run exists only as a draft not worked out. */
  estimate: boolean;
  gaps: MonthGap[];
  /** Reversed runs left out of it. */
  reversed: number;
  /** Released runs with someone (in the filter) left out of the bank file and still not paid. */
  stillUnpaid: DashboardRun[];
  /** Runs whose payslips don't equal their own totals: the month shows no figures. */
  broken: DashboardRun[];
}

export interface PayDashboard {
  month: PayMonth;
  previous: PayMonth;
  /** Up to 6 months to the chosen one, from the first month with a run. */
  trend: PayMonth[];
  /** The chosen month by the person's own department today, most pay first, none last. */
  departments: (PayRow & { label: string })[];
}

const zero = (): Amounts => Object.fromEntries(AMOUNTS.map((a) => [a, 0n])) as unknown as Amounts;

function rowOf(key: string, slips: readonly DashboardSlip[]): PayRow {
  const amounts = zero();
  const net = new Map<string, Kobo>();
  for (const s of slips) {
    for (const a of AMOUNTS) amounts[a] += s.amounts[a];
    net.set(s.workerId, (net.get(s.workerId) ?? 0n) + s.amounts.net);
  }
  const people = [...net.values()].filter((n) => n > 0n).length;
  return { key, amounts, people, nothingToTake: net.size - people, payslips: slips.length };
}

export function buildPayDashboard(input: {
  runs: readonly DashboardRun[];
  /** The payslips of every counted run in the 6 months. */
  slips: readonly DashboardSlip[];
  /** Runs whose payslips don't add up to them. */
  broken: ReadonlySet<string>;
  /** Everyone's department today; null for none. */
  departmentOf: ReadonlyMap<string, string | null>;
  departments: readonly DepartmentNode[];
  /** By run: people left out of a released run's bank file and still not paid. */
  stillUnpaid?: ReadonlyMap<string, readonly string[]> | null;
  month: Month;
  /** A department (with those under it), `NONE`, or null for everyone. */
  department: string | null;
}): PayDashboard {
  const { runs, broken, departmentOf, month, department } = input;
  const paths = departmentPaths(input.departments);
  const own = (workerId: string) => {
    const id = departmentOf.get(workerId) ?? null;
    return id !== null && paths.has(id) ? id : NONE;
  };
  const wanted = (workerId: string) => {
    if (department === null) return true;
    const id = own(workerId);
    return department === NONE
      ? id === NONE
      : id !== NONE && isInDepartment(paths.get(id) ?? [], department);
  };
  const slips = input.slips.filter((s) => wanted(s.workerId));
  const byRun = new Map<string, DashboardSlip[]>();
  for (const s of slips) byRun.set(s.runId, [...(byRun.get(s.runId) ?? []), s]);

  const waiting = new Set(
    runs
      .filter((r) => r.kind === "reversal" && r.status === "review" && r.discardedAt === null)
      .map((r) => r.reversesRunId),
  );
  const monthOf = (key: Month): PayMonth => {
    const inMonth = runs.filter((r) => monthOfRun(r) === key);
    const counted = inMonth.filter((r) => howCounted(r) !== null);
    const mainRuns = counted.filter((r) => r.kind === "regular").length;
    const gaps: MonthGap[] = [
      ...(mainRuns > 0
        ? []
        : [
            {
              kind: "no_main_run" as const,
              prepared: inMonth.some(
                (r) => r.kind === "regular" && r.status === "draft" && r.discardedAt === null,
              ),
            },
          ]),
      ...counted
        .filter((r) => howCounted(r) === "estimate")
        .map((run) => ({
          kind: "not_released" as const,
          run,
          reversalWaiting: waiting.has(run.id),
        })),
    ];
    return {
      ...rowOf(
        key,
        counted.flatMap((r) => byRun.get(r.id) ?? []),
      ),
      runs: counted.length,
      mainRuns,
      // A released month with only off-cycle pay is final for what it holds; a note says the rest.
      estimate: counted.length > 0 && gaps.some((g) => g.kind === "not_released" || g.prepared),
      gaps,
      reversed: inMonth.filter((r) => r.kind !== "reversal" && r.status === "reversed").length,
      stillUnpaid: counted.filter((r) => (input.stillUnpaid?.get(r.id) ?? []).some(wanted)),
      broken: counted.filter((r) => broken.has(r.id)),
    };
  };

  const chosen = monthOf(month);
  const window = Array.from({ length: 6 }, (_, i) => addMonths(month, i - 5)).map(monthOf);
  const first = window.findIndex((m) => m.runs > 0);
  const monthRuns = new Set(
    runs.filter((r) => howCounted(r) !== null && monthOfRun(r) === month).map((r) => r.id),
  );
  const groups = new Map<string, DashboardSlip[]>();
  if (chosen.broken.length === 0) {
    for (const s of slips) {
      if (!monthRuns.has(s.runId)) continue;
      const key = own(s.workerId);
      groups.set(key, [...(groups.get(key) ?? []), s]);
    }
  }
  return {
    month: chosen,
    previous: monthOf(addMonths(month, -1)),
    trend: first < 0 ? [chosen] : window.slice(first),
    departments: [...groups]
      .map(([key, list]) => ({
        ...rowOf(key, list),
        label: key === NONE ? "No department" : pathLabel(paths.get(key) ?? []),
      }))
      .sort((a, b) => {
        if ((a.key === NONE) !== (b.key === NONE)) return a.key === NONE ? 1 : -1;
        const d = b.amounts.gross - a.amounts.gross;
        return d > 0n ? 1 : d < 0n ? -1 : a.label.localeCompare(b.label);
      }),
  };
}

export type PayChange =
  | { kind: "change"; kobo: Kobo; text: string; estimate: boolean }
  /** Not compared, and why: a month without its main run would read as a fall or a jump. */
  | { kind: "none"; why: string };

function missingMainRun(m: PayMonth, thisMonth: Month): string {
  const whose = m.key === thisMonth ? "This month's" : `${monthLabel(m.key)}'s`;
  const prepared = m.gaps.some((g) => g.kind === "no_main_run" && g.prepared);
  return prepared
    ? `${whose} main run isn't worked out yet`
    : m.runs > 0
      ? `${whose} main run isn't there, only off-cycle pay`
      : `${monthLabel(m.key)} has no pay run`;
}

/** "two main runs". */
export const mainRunsText = (n: number): string => `${n === 2 ? "two" : n} main runs`;

export function payChange(d: PayDashboard, thisMonth: Month): PayChange {
  const { month, previous } = d;
  const broken = [month, previous].find((m) => m.broken.length > 0);
  if (broken) return { kind: "none", why: `${monthLabel(broken.key)}'s figures aren't shown` };
  const missing = [month, previous].find((m) => m.mainRuns === 0);
  if (missing) return { kind: "none", why: missingMainRun(missing, thisMonth) };
  // The pay calendar moved: two monthly runs end in one month, so one side holds two months' pay.
  if (month.mainRuns !== previous.mainRuns) {
    const more = month.mainRuns > previous.mainRuns ? month : previous;
    return {
      kind: "none",
      why: `${monthLabel(more.key)} has ${mainRunsText(more.mainRuns)}`,
    };
  }
  const before = previous.amounts.gross;
  const kobo = month.amounts.gross - before;
  const abs = kobo < 0n ? -kobo : kobo;
  const than = monthLabel(previous.key);
  const tenths = before > 0n ? roundHalfUp(abs * 1000n, before) : null;
  const percent =
    tenths === null
      ? ""
      : tenths === 0n
        ? " less than 0.1%"
        : ` ${tenths / 10n}${tenths % 10n === 0n ? "" : `.${tenths % 10n}`}%`;
  return {
    kind: "change",
    kobo,
    text: kobo === 0n ? `Same as ${than}` : `${kobo > 0n ? "Up" : "Down"}${percent} on ${than}`,
    estimate: month.estimate || previous.estimate,
  };
}

/** "+₦120,000.00", "-₦5,000.00", "₦0.00". */
export const signedNaira = (kobo: Kobo): string => `${kobo > 0n ? "+" : ""}${formatNaira(kobo)}`;

export const peopleText = (n: number): string =>
  `${n.toLocaleString("en-NG")} ${n === 1 ? "person" : "people"}`;

/** The answer in one sentence. */
export function paySentence(d: PayDashboard, department: string | null, thisMonth: Month): string {
  const { month } = d;
  const name = monthLabel(month.key);
  if (month.broken.length > 0) return `${name}'s figures aren't shown: a run doesn't add up.`;
  if (month.runs === 0) return `No pay run counts in ${name} yet.`;
  const where = department ? ` in ${department}` : "";
  const change = payChange(d, thisMonth);
  const against =
    change.kind === "none"
      ? ""
      : change.kobo === 0n
        ? `, the same as ${monthLabel(d.previous.key)}`
        : `, ${formatNairaShort(change.kobo < 0n ? -change.kobo : change.kobo)} ${change.kobo > 0n ? "more" : "less"} than ${monthLabel(d.previous.key)}`;
  return `${month.estimate ? "Estimate: " : ""}${name} pay is ${formatNairaShort(month.amounts.gross)} for ${peopleText(month.people)}${where}${against}.`;
}
