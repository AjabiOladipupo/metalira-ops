/**
 * Timesheet approval and Work Units (slice 4.3). The database decides (migration
 * 20261121130000: private.timesheet_line_is_clean, private.work_unit_billable); this mirror keeps
 * the same rules for the screens, the previews, Lira and the unit tests. tests/rls checks the SQL
 * agrees. Minutes only: no money anywhere.
 */

import { TIMESHEET_EXCEPTION_LABELS, type TimesheetException } from "./minutes";

export type LineStatus = "pending" | "approved" | "rejected" | "disputed";
export type DecisionKind = "approved" | "rejected" | "disputed" | "reopened";
export type ContractType = "manned_post" | "per_visit" | "fixed_monthly" | "per_job";
export type PunchSource = "self" | "supervisor";

/**
 * Exceptions that never stop "Approve N clean" (must-do 2): `supervisor` always, and
 * `no_location` / `no_selfie` only when every punch on the line that carries them was made by a
 * supervisor (a crew clock-in has no worker location or selfie by design; slice 3.6). Everything
 * else, `corrected` included, needs the approver to open the day.
 */
export const ALWAYS_INFORMATIONAL: readonly TimesheetException[] = ["supervisor"];
export const SUPERVISOR_INFORMATIONAL: readonly TimesheetException[] = ["no_location", "no_selfie"];

export interface CleanInput {
  status: LineStatus;
  exceptions: readonly string[];
  needsReview: boolean;
  inPunch: { source: PunchSource; flags: readonly string[] } | null;
  outPunch: { source: PunchSource; flags: readonly string[] } | null;
}

/** The exceptions that need a person, after the informational ones are set aside. */
export function blockingExceptions(input: Omit<CleanInput, "status" | "needsReview">): string[] {
  const supervisor = input.exceptions.includes("supervisor");
  const selfCarries = (name: string) =>
    [input.inPunch, input.outPunch].some(
      (p) => p !== null && p.source !== "supervisor" && p.flags.includes(name),
    );
  return input.exceptions.filter((name) => {
    if ((ALWAYS_INFORMATIONAL as readonly string[]).includes(name)) return false;
    if (
      (SUPERVISOR_INFORMATIONAL as readonly string[]).includes(name) &&
      supervisor &&
      !selfCarries(name)
    ) {
      return false;
    }
    return true;
  });
}

/** Clean: pending, nothing to review, and no exception but the informational ones. */
export function isCleanLine(input: CleanInput): boolean {
  return input.status === "pending" && !input.needsReview && blockingExceptions(input).length === 0;
}

export interface StrictPunch {
  source: PunchSource;
  /** The punch's geofence result: inside, near, outside or unknown. */
  geofence: string | null;
}

export interface StrictInput {
  status: LineStatus;
  exceptions: readonly string[];
  needsReview: boolean;
  /** On a rostered shift. */
  hasShift: boolean;
  /** The shift (or its clock-out window) hasn't finished. */
  running: boolean;
  otMinutes: number;
  inPunch: StrictPunch | null;
  outPunch: StrictPunch | null;
}

/**
 * Lira's "clean" (owner decision 44, 3 Dec 2026; slice L2.15): no flags at all. Pending and not
 * marked for a time check; on a rostered shift that has finished; a clock-in and a clock-out,
 * both made on the worker's own phone (never a crew clock-in: owner's answer 1) and both inside
 * the geofence; no overtime; and an empty exceptions list, so `supervisor`, `corrected`, `near`,
 * `no_location`, `no_selfie` and the device-time flags all keep the day for a person. Stricter
 * than `isCleanLine` (the screen's "Approve N clean"), which sets some flags aside. The database's
 * twin is private.timesheet_line_is_strictly_clean (migration 20261206040000); tests/rls checks
 * they agree.
 */
export function isStrictlyCleanLine(input: StrictInput): boolean {
  const own = (p: StrictPunch | null) =>
    p !== null && p.source === "self" && p.geofence === "inside";
  return (
    input.status === "pending" &&
    !input.needsReview &&
    input.hasShift &&
    !input.running &&
    input.otMinutes === 0 &&
    input.exceptions.length === 0 &&
    own(input.inPunch) &&
    own(input.outPunch)
  );
}

/**
 * Whether a Work Unit on a contract of this type is billable: manned_post and per_visit are
 * billed by the unit; fixed_monthly and per_job by month or job (Phase 6), so their units are
 * recorded but not billable.
 */
export function workUnitBillable(type: ContractType | string | null): boolean {
  return type === "manned_post" || type === "per_visit";
}

/**
 * A day makes a Work Unit when it is on a client's shift and counted minutes. A shift at one of the
 * company's offices (slice HO.2) never does: its post has no contract, so
 * private.timesheet_approve_one makes none, and office days are never billed.
 */
export function makesWorkUnit(line: {
  hasShift: boolean;
  workedMinutes: number;
  otMinutes: number;
  office?: boolean;
}): boolean {
  return line.hasShift && !line.office && (line.workedMinutes > 0 || line.otMinutes > 0);
}

/** Why "Approve N clean" left a day out (the codes approve_clean_timesheet_lines returns). */
export type CleanRefusal =
  | "not_found"
  | "own"
  | "not_yours"
  | "decided"
  | "disputed"
  | "running"
  | "needs_review"
  | "flagged"
  /** Lira's strictly clean card only (L2.15): a day in a posted pay period, skipped. */
  | "posted"
  /** Lira's strictly clean card only (L2.15): no longer strictly clean at Confirm, skipped. */
  | "changed";

export const CLEAN_REFUSAL_TEXT: Record<CleanRefusal, string> = {
  not_found: "Not found",
  own: "Your own day",
  not_yours: "Doesn't report to you",
  decided: "Already decided",
  disputed: "Disputed: decide it on its own",
  running: "Shift hasn't finished",
  needs_review: "Time needs checking",
  flagged: "Flagged",
  posted: "In a posted pay period",
  changed: "Changed since the card: it has a flag now",
};

export interface CleanCandidate {
  id: string;
  status: LineStatus;
  clean: boolean;
  running: boolean;
  canDecide: boolean;
}

/** The days "Approve N clean" offers: clean, finished and the caller's to decide. */
export function cleanLineIds(lines: readonly CleanCandidate[]): string[] {
  return lines
    .filter((l) => l.status === "pending" && l.clean && !l.running && l.canDecide)
    .map((l) => l.id);
}

export const LINE_STATUS_TEXT: Record<LineStatus, string> = {
  pending: "Needs decision",
  approved: "Approved",
  rejected: "Rejected",
  disputed: "Disputed",
};

export const DECISION_TEXT: Record<DecisionKind, string> = {
  approved: "Approved",
  rejected: "Rejected",
  disputed: "Disputed by the worker",
  reopened: "Reopened",
};

/** The exceptions in words, informational ones last. */
export function exceptionLabels(exceptions: readonly string[]): string[] {
  return exceptions
    .filter((e): e is TimesheetException => e in TIMESHEET_EXCEPTION_LABELS)
    .map((e) => TIMESHEET_EXCEPTION_LABELS[e]);
}

/** The first exception that needs a person, in words ("No clock-out"), or null. */
export function headlineFlag(exceptions: readonly string[]): string | null {
  const first = exceptions.find(
    (e) => !(ALWAYS_INFORMATIONAL as readonly string[]).includes(e) && e !== "corrected",
  );
  if (first && first in TIMESHEET_EXCEPTION_LABELS) {
    return TIMESHEET_EXCEPTION_LABELS[first as TimesheetException];
  }
  if (exceptions.includes("supervisor")) return TIMESHEET_EXCEPTION_LABELS.supervisor;
  if (exceptions.includes("corrected")) return TIMESHEET_EXCEPTION_LABELS.corrected;
  return null;
}

export interface ReviewPunch {
  recordedAt: number;
  deviceTime: number;
  receivedAt: number;
  timeSource: "elapsed" | "offset" | "device" | string;
}

/** "3 h", "45 min", "2 days": a gap in words, rounded down. */
export function formatGap(ms: number): string {
  const minutes = Math.floor(Math.abs(ms) / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.floor(hours / 24)} days`;
}

/**
 * Why a day needs its time checked (owner decision 12), in plain words for the list:
 * "Sent 3 h after the time it claims" (a punch the server received long after its time),
 * "Phone time not checked" (the server couldn't check the phone's clock).
 */
export function reviewReasons(
  exceptions: readonly string[],
  punches: readonly (ReviewPunch | null)[],
): string[] {
  const out: string[] = [];
  if (exceptions.includes("delayed") || exceptions.includes("late_sync")) {
    const gaps = punches
      .filter((p): p is ReviewPunch => p !== null)
      .map((p) => p.receivedAt - p.recordedAt)
      .filter((gap) => gap > 0);
    const gap = gaps.length > 0 ? Math.max(...gaps) : 0;
    out.push(gap >= 60_000 ? `Sent ${formatGap(gap)} after the time it claims` : "Sent late");
  }
  if (exceptions.includes("time_unverified")) out.push("Phone time not checked");
  return out;
}

/** "Matched", "11 min behind, corrected", "4 min ahead, corrected". */
export function deviceVsServer(driftSeconds: number | null): string {
  if (driftSeconds === null) return "Not known";
  const minutes = Math.round(Math.abs(driftSeconds) / 60);
  if (minutes === 0) return "Matched";
  return `${minutes} min ${driftSeconds > 0 ? "ahead" : "behind"}, corrected`;
}

/** "18 m, inside the site" from a punch's distance and geofence result. */
export function distanceText(distanceM: number | null, geofence: string | null): string {
  const where =
    geofence === "inside"
      ? "inside the site"
      : geofence === "near"
        ? "near the site"
        : geofence === "outside"
          ? "outside the site"
          : "location not known";
  if (distanceM === null) return where.charAt(0).toUpperCase() + where.slice(1);
  return `${distanceM.toLocaleString("en-NG")} m, ${where}`;
}

/** "Own phone" or "Supervisor crew clock-in". */
export function methodText(source: string | null): string {
  if (source === "supervisor") return "Supervisor crew clock-in";
  if (source === "self") return "Own phone";
  return "No clock-in";
}

/**
 * The Work Unit an approval makes, in words, for the detail panel: "Work Unit · 12 h · billable"
 * or why it makes none. Minutes only; Phase 6 prices it.
 */
export function workUnitText(line: {
  hasShift: boolean;
  workedMinutes: number;
  otMinutes: number;
  contractType: string | null;
  status: LineStatus;
  workUnitId: string | null;
  office?: boolean;
}): string {
  // Slice HO.2: an office shift is paid like any shift and never billed.
  if (line.office) return "Office · not billed";
  if (!line.hasShift) return "Not billed: a day with no shift";
  if (line.status === "approved") {
    return line.workUnitId ? "Approved work recorded" : "Not billed: no minutes";
  }
  if (!makesWorkUnit(line)) return "Not billed until minutes are counted";
  return workUnitBillable(line.contractType)
    ? "Approving makes it ready to bill"
    : "Approving counts it as work, billed with the contract";
}
