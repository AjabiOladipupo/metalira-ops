/**
 * Rotation patterns (slice L2.19, docs/LIRA.md "L2.19 Rotation patterns"). Pure and isomorphic.
 *
 * A pattern is a cycle of day codes, up to 84 days: `D` a day on, `N` a night on, `O` a day off.
 * The owner's rotation (decision 13, 3 Dec 2026) is 5 working days and 2 off days in each 7
 * days, "DDDDDOO", and the off days can move: the roster is what counts, so a person moves an off
 * day on the roster and payroll follows the roster. A worker's rotation starts the cycle on its
 * anchor date (day 1) and runs between its effective dates; a day before the anchor counts back
 * through the cycle, so the anchor can be any day.
 *
 * Shift times are never in the pattern: a post has one shift a day, with the times of its roster
 * requirement, so `D` days go on the rotation's post and `N` days on its night post (or, for a
 * nights-only pattern, its one post).
 *
 * `planRotations` works out, for each rotation, the assignments a window of days would add and
 * the days it skips, by the checks `assign_worker_to_shift` makes (the post isn't staffed that
 * day, the worker has left or not started, approved leave, the shift is full, an overlapping
 * shift). Approved leave wins: those days are skipped and listed. The database checks every row
 * again when it is assigned.
 */

import { addDays } from "@/lib/dates";
import { spanDays } from "@/lib/leave/days";

export type RotationCode = "D" | "N" | "O";

/** The longest cycle a pattern may have, in days. */
export const ROTATION_MAX_DAYS = 84;
/** The most weeks one apply looks ahead. */
export const ROTATION_MAX_WEEKS = 6;
/** The most people one apply lists (one row each). */
export const ROTATION_MAX_ROWS = 30;
/** The most assignments one apply makes. */
export const ROTATION_MAX_ASSIGNMENTS = 300;

const CYCLE = /^[DNO]{1,84}$/;

export interface RotationPreset {
  key: string;
  name: string;
  cycle: string;
  note: string;
}

/**
 * Patterns a company starts from. The first is the owner's (decision 13): 5 working days and 2
 * off days in each 7 days. The others are the plan's examples.
 */
export const ROTATION_PRESETS: readonly RotationPreset[] = [
  {
    key: "five_two",
    name: "5 on, 2 off",
    cycle: "DDDDDOO",
    note: "5 working days and 2 off days in each 7 days. Move an off day on the rota when you need to.",
  },
  {
    key: "four_four_four",
    name: "4 days, 4 nights, 4 off",
    cycle: "DDDDNNNNOOOO",
    note: "A 12-day cycle: 4 day shifts, 4 night shifts, then 4 days off.",
  },
  {
    key: "fourteen_fourteen",
    name: "14 on, 14 off",
    cycle: `${"D".repeat(14)}${"O".repeat(14)}`,
    note: "A 28-day hitch: 14 days on, then 14 days off.",
  },
  {
    key: "twentyeight_twentyeight",
    name: "28 on, 28 off",
    cycle: `${"D".repeat(28)}${"O".repeat(28)}`,
    note: "A 56-day hitch: 28 days on, then 28 days off.",
  },
];

export const DEFAULT_ROTATION_PRESET = ROTATION_PRESETS[0]!;

/** A cycle's codes, or null when the text isn't a valid cycle (1 to 84 codes, at least one on). */
export function parseCycle(text: string): RotationCode[] | null {
  const clean = text.replace(/\s+/g, "").toUpperCase();
  if (!CYCLE.test(clean) || !/[DN]/.test(clean)) return null;
  return [...clean] as RotationCode[];
}

export function hasNights(cycle: string): boolean {
  return cycle.includes("N");
}

export function hasDays(cycle: string): boolean {
  return cycle.includes("D");
}

/** Whether a rotation on this cycle needs a night post as well as its post. */
export function needsNightPost(cycle: string): boolean {
  return hasDays(cycle) && hasNights(cycle);
}

/** "5 on, 2 off · 7-day cycle", "4 days, 4 nights, 4 off · 12-day cycle". */
export function cycleSummary(cycle: string): string {
  const days = [...cycle].filter((c) => c === "D").length;
  const nights = [...cycle].filter((c) => c === "N").length;
  const off = [...cycle].filter((c) => c === "O").length;
  const parts: string[] = [];
  if (nights === 0) parts.push(`${days} on`);
  else if (days === 0) parts.push(`${nights} ${nights === 1 ? "night" : "nights"} on`);
  else {
    parts.push(
      `${days} ${days === 1 ? "day" : "days"}`,
      `${nights} ${nights === 1 ? "night" : "nights"}`,
    );
  }
  if (off > 0) parts.push(`${off} off`);
  return `${parts.join(", ")} · ${cycle.length}-day cycle`;
}

/** Days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return to >= from ? spanDays(from, to) - 1 : -(spanDays(to, from) - 1);
}

/** The code of `date` on a cycle that starts (day 1) on `anchor`; before the anchor it counts back. */
export function codeOn(cycle: string, anchor: string, date: string): RotationCode {
  const n = cycle.length;
  const offset = (((daysBetween(anchor, date) % n) + n) % n) as number;
  return cycle[offset] as RotationCode;
}

export interface RotationVersion {
  id: string;
  workerId: string;
  patternId: string;
  patternName: string;
  cycle: string;
  /** D days, and N days of a nights-only pattern. */
  postId: string;
  /** N days of a pattern with days and nights. */
  nightPostId: string | null;
  anchorDate: string;
  effectiveFrom: string;
  effectiveTo: string | null;
}

/** The post a code's day is rostered on, or null for an off day. */
export function postFor(
  version: Pick<RotationVersion, "postId" | "nightPostId">,
  code: RotationCode,
): string | null {
  if (code === "O") return null;
  if (code === "N") return version.nightPostId ?? version.postId;
  return version.postId;
}

export interface RotationDay {
  date: string;
  code: RotationCode;
  /** Null on an off day. */
  postId: string | null;
}

/** Each day of the version between `from` and `to` (both included), with its code and post. */
export function expandRotation(version: RotationVersion, from: string, to: string): RotationDay[] {
  const start = version.effectiveFrom > from ? version.effectiveFrom : from;
  const end = version.effectiveTo !== null && version.effectiveTo < to ? version.effectiveTo : to;
  if (start > end) return [];
  const out: RotationDay[] = [];
  const n = spanDays(start, end);
  for (let i = 0; i < n; i += 1) {
    const date = addDays(start, i);
    const code = codeOn(version.cycle, version.anchorDate, date);
    out.push({ date, code, postId: postFor(version, code) });
  }
  return out;
}

/** The version in force on `date`, if any. */
export function versionOn<T extends Pick<RotationVersion, "effectiveFrom" | "effectiveTo">>(
  versions: readonly T[],
  date: string,
): T | null {
  return (
    versions.find(
      (v) => v.effectiveFrom <= date && (v.effectiveTo === null || v.effectiveTo >= date),
    ) ?? null
  );
}

/**
 * The roster grid's badges (slice L2.19): for each assigned shift whose worker has a rotation in
 * force that day, the pattern's name, with "off day" when the rotation has them off that day.
 */
export function rotationBadgesFor(
  assignments: readonly { id: string; workerId: string; date: string }[],
  byWorker: ReadonlyMap<
    string,
    readonly Pick<
      RotationVersion,
      "patternName" | "cycle" | "anchorDate" | "effectiveFrom" | "effectiveTo"
    >[]
  >,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of assignments) {
    const versions = byWorker.get(a.workerId);
    if (!versions) continue;
    const v = versionOn(versions, a.date);
    if (!v) continue;
    out[a.id] =
      codeOn(v.cycle, v.anchorDate, a.date) === "O" ? `${v.patternName} · off day` : v.patternName;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Planning a window
// ---------------------------------------------------------------------------------------------

export interface PlanWorker {
  id: string;
  name: string;
  startDate: string;
  endDate: string | null;
  ended: boolean;
}

/** A post's shift on one day, with the requirement in force and who is on it now. */
export interface PlanPostDay {
  postId: string;
  siteId: string;
  date: string;
  startsAt: string;
  endsAt: string;
  required: number;
  assigned: readonly string[];
}

export interface PlanBooked {
  workerId: string;
  date: string;
  startsAt: string;
  endsAt: string;
  postId: string;
}

export interface PlanLeave {
  workerId: string;
  startDate: string;
  endDate: string;
}

export interface PlanState {
  /** The first and last day of the window (both included). */
  from: string;
  to: string;
  versions: readonly RotationVersion[];
  workers: readonly PlanWorker[];
  postDays: readonly PlanPostDay[];
  /** The workers' own assignments now, from the day before the window to the day after. */
  booked: readonly PlanBooked[];
  /** Approved leave. */
  leave: readonly PlanLeave[];
  /** Slice 12.9: days a person doesn't clock in, so no shift is added. */
  attendanceOff?: readonly PlanLeave[];
  /** Slice 12.8d: the viewer's own records. Rotations are at clients' sites, so none is added. */
  ownWorkerIds?: readonly string[];
}

export type SkipReason =
  "own" | "not_staffed" | "not_employed" | "no_clock_in" | "on_leave" | "full" | "overlap";

export const SKIP_TEXT: Record<SkipReason, string> = {
  own: "your own shifts, so someone else adds them",
  not_staffed: "the post isn't staffed that day",
  not_employed: "not employed that day",
  no_clock_in: "doesn't clock in then",
  on_leave: "on approved leave",
  full: "the shift already has the people it needs",
  overlap: "already on an overlapping shift",
};

export interface PlannedShift {
  postId: string;
  date: string;
  startsAt: string;
  endsAt: string;
}

export interface SkippedDay {
  postId: string;
  date: string;
  reason: SkipReason;
}

export interface WorkerPlan {
  /** "r1", "r2", … in the plan's order. */
  key: string;
  workerId: string;
  name: string;
  /** The versions the window used (usually one). */
  rotationIds: string[];
  patternName: string;
  shifts: PlannedShift[];
  skipped: SkippedDay[];
  /** Rotation days already on the roster for this worker at that post. */
  already: number;
}

function overlaps(
  a: { startsAt: string; endsAt: string },
  b: { startsAt: string; endsAt: string },
) {
  return (
    Date.parse(a.startsAt) < Date.parse(b.endsAt) && Date.parse(b.startsAt) < Date.parse(a.endsAt)
  );
}

/**
 * Every rotation's window, worker by worker in the order of `state.workers` (by name), each
 * worker's days in date order. Planned shifts are booked on paper before the next row, so two
 * rotations never fill one place twice and one worker is never planned onto overlapping shifts.
 * A worker with nothing to add and nothing skipped gets no row.
 */
export function planRotations(state: PlanState): WorkerPlan[] {
  const postDays = new Map<string, PlanPostDay>();
  for (const pd of state.postDays) postDays.set(`${pd.postId}|${pd.date}`, pd);
  const taken = new Map<string, number>();
  for (const pd of state.postDays) taken.set(`${pd.postId}|${pd.date}`, pd.assigned.length);
  const booked = new Map<
    string,
    { startsAt: string; endsAt: string; postId: string; date: string }[]
  >();
  for (const b of state.booked) {
    const list = booked.get(b.workerId) ?? [];
    list.push(b);
    booked.set(b.workerId, list);
  }

  const out: WorkerPlan[] = [];
  for (const worker of state.workers) {
    const versions = state.versions
      .filter((v) => v.workerId === worker.id)
      .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
    if (versions.length === 0) continue;
    const plan: WorkerPlan = {
      key: "",
      workerId: worker.id,
      name: worker.name,
      rotationIds: [],
      patternName: versions[versions.length - 1]!.patternName,
      shifts: [],
      skipped: [],
      already: 0,
    };
    const mine = booked.get(worker.id) ?? [];
    const leave = state.leave.filter((l) => l.workerId === worker.id);
    const off = (state.attendanceOff ?? []).filter((l) => l.workerId === worker.id);
    for (const version of versions) {
      const days = expandRotation(version, state.from, state.to).filter((d) => d.postId !== null);
      if (days.length > 0) plan.rotationIds.push(version.id);
      for (const day of days) {
        const postId = day.postId!;
        const key = `${postId}|${day.date}`;
        const pd = postDays.get(key);
        const skip = (reason: SkipReason) => plan.skipped.push({ postId, date: day.date, reason });
        if (pd?.assigned.includes(worker.id)) {
          plan.already += 1;
          continue;
        }
        if (state.ownWorkerIds?.includes(worker.id)) {
          skip("own");
          continue;
        }
        if (!pd) {
          skip("not_staffed");
          continue;
        }
        const employed =
          worker.startDate <= day.date && (worker.endDate === null || worker.endDate >= day.date);
        if (!employed) {
          skip("not_employed");
          continue;
        }
        if (off.some((l) => l.startDate <= day.date && l.endDate >= day.date)) {
          skip("no_clock_in");
          continue;
        }
        if (leave.some((l) => l.startDate <= day.date && l.endDate >= day.date)) {
          skip("on_leave");
          continue;
        }
        if ((taken.get(key) ?? 0) >= pd.required) {
          skip("full");
          continue;
        }
        const shift = { startsAt: pd.startsAt, endsAt: pd.endsAt };
        if (mine.some((b) => overlaps(b, shift))) {
          skip("overlap");
          continue;
        }
        plan.shifts.push({ postId, date: day.date, startsAt: pd.startsAt, endsAt: pd.endsAt });
        taken.set(key, (taken.get(key) ?? 0) + 1);
        mine.push({ ...shift, postId, date: day.date });
      }
    }
    booked.set(worker.id, mine);
    if (plan.shifts.length === 0 && plan.skipped.length === 0) continue;
    plan.key = `r${out.length + 1}`;
    out.push(plan);
  }
  return out;
}

/**
 * Everything a row showed, in a fixed order, for its pin: the worker, the rotations, each shift
 * with its times, each skipped day with its reason, and the days already on the roster.
 */
export function planFingerprint(plan: WorkerPlan): string {
  return JSON.stringify([
    plan.workerId,
    [...plan.rotationIds].sort(),
    plan.shifts.map((s) => [s.postId, s.date, s.startsAt, s.endsAt]),
    plan.skipped.map((s) => [s.postId, s.date, s.reason]),
    plan.already,
  ]);
}

/** "8 Dec", "8 to 10 Dec" style ranges for a sorted list of dates: consecutive days join. */
export function dateRuns(dates: readonly string[]): { from: string; to: string }[] {
  const sorted = [...new Set(dates)].sort();
  const runs: { from: string; to: string }[] = [];
  for (const d of sorted) {
    const last = runs[runs.length - 1];
    if (last && addDays(last.to, 1) === d) last.to = d;
    else runs.push({ from: d, to: d });
  }
  return runs;
}
