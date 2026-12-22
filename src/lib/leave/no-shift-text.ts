/** Words for leave days with no shift (slice 12.10), shared by the run's card and its preview. */
import { addDays } from "@/lib/dates";

import type { NoShiftHow } from "./no-shift";
import { formatLeaveRange } from "./requests";

/** Consecutive dates joined into runs, for labels. */
export function dateRuns(dates: readonly string[]): { from: string; to: string }[] {
  const runs: { from: string; to: string }[] = [];
  for (const d of [...new Set(dates)].sort()) {
    const last = runs[runs.length - 1];
    if (last && addDays(last.to, 1) === d) last.to = d;
    else runs.push({ from: d, to: d });
  }
  return runs;
}

/** "6 to 9 Oct 2026, 13 Oct 2026", or "None". */
export function formatLeaveDays(days: readonly string[]): string {
  if (days.length === 0) return "None";
  return dateRuns(days)
    .map((r) => formatLeaveRange(r.from, r.to))
    .join(", ");
}

/**
 * What to do about late leave for someone who joined or left in the paid cycle. An adjustment can add
 * pay; one that takes money off needs a loan, an advance or the worker's own written request (MLSX9).
 */
export const LATE_PART_HOW =
  "If they are owed more, add an earning adjustment. If they were paid too much, a deduction by hand is only allowed when they ask for it in writing; otherwise settle it with them outside payroll.";

/** Why a day counts as it does. */
export const NO_SHIFT_HOW: Record<NoShiftHow, string> = {
  answer: "answered by payroll",
  rotation: "from their rotation",
  weekly: "from their usual week on the rota",
  usual: "from their usual working days",
  unclear: "their week changes, so nobody guessed",
};

export interface LeaveDay {
  date: string;
  how: NoShiftHow;
  working: boolean;
  applies: boolean;
  /** Late leave of a paid cycle they joined or left in: payroll can't work it out again. */
  part?: boolean;
}

/** "5 working days: 6 to 10 Oct 2026, from their usual week on the rota", one line per reason. */
export function leaveDayLines(all: readonly LeaveDay[]): string[] {
  const days = all.filter((d) => !d.part);
  const lines: string[] = [];
  const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
  const dates = (list: readonly LeaveDay[]) => formatLeaveDays(list.map((d) => d.date));
  for (const how of ["answer", "rotation", "weekly", "usual"] as const) {
    const on = days.filter((d) => d.applies && d.how === how && d.working);
    if (on.length > 0)
      lines.push(`${count(on.length, "working day")}, ${NO_SHIFT_HOW[how]}: ${dates(on)}`);
  }
  const off = days.filter((d) => d.applies && d.how !== "unclear" && !d.working);
  if (off.length > 0) lines.push(`${count(off.length, "day")} off: ${dates(off)}`);
  const open = days.filter((d) => !d.applies || d.how === "unclear");
  if (open.length > 0)
    lines.push(`${count(open.length, "day")} nobody has answered for: ${dates(open)}`);
  const part = all.filter((d) => d.part);
  if (part.length > 0)
    lines.push(
      `${count(part.length, "day")} of a paid cycle they joined or left in: ${dates(part)}. An answer can't change that cycle. ${LATE_PART_HOW}`,
    );
  return lines;
}
