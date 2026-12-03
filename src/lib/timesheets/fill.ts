/**
 * Lira's timesheet fill-and-approve card (slice L2.7, owner's answers of 3 Dec 2026 in
 * docs/LIRA.md "Timesheet fill-and-approve"). Pure: which pending days are filled to their
 * rostered hours, which are approved as clean, and which stay for a person, with why.
 *
 * - **Incomplete** (filled): a pending day on a rostered shift with a punch missing (a clock-in
 *   with no clock-out, or a clock-out with no clock-in) or with fewer minutes worked than the
 *   shift (late or left early). It is brought up to the shift's scheduled minutes and never
 *   past them: overtime is never added, and a day that already has overtime stays for a person.
 *   A day with no punches at all (a no-show) is never filled.
 * - **Clean** (decision 44, stricter than the screen's "Approve N clean"): a pending day on a
 *   rostered shift that has finished, with a clock-in and a clock-out both inside the geofence,
 *   made on the worker's own phone, and no exception at all (no late, early, missing-punch,
 *   overtime, device-time, crew or any other flag).
 * - Everything else stays pending for a person on the screen, counted by reason. A person's own
 *   days, days they can't decide, and days in a posted pay period are never touched.
 *
 * Minutes only, no money: what a day bills is priced from the rate card by the billing engine.
 */

import { makesWorkUnit, workUnitBillable, type LineStatus } from "./approval";
import { formatMinutes } from "./minutes";

export interface FillPunch {
  id: string;
  /** The punch's geofence result: inside, near, outside or unknown. */
  geofence: string | null;
  source: "self" | "supervisor";
}

/** One timesheet day as the screen's own read returns it, with what the card needs. */
export interface FillDay {
  id: string;
  workerId: string;
  workerName: string;
  staffId: string | null;
  workDate: string;
  status: LineStatus;
  hasShift: boolean;
  siteId: string | null;
  siteName: string | null;
  clientName: string | null;
  contractType: string | null;
  postUnit: string | null;
  scheduledMinutes: number;
  workedMinutes: number;
  otMinutes: number;
  exceptions: readonly string[];
  needsReview: boolean;
  running: boolean;
  canDecide: boolean;
  inPunch: FillPunch | null;
  outPunch: FillPunch | null;
  /** The person asking's own day (their own worker record). */
  own: boolean;
  /** In a pay period an approved or released payroll run covers. */
  posted: boolean;
}

/** Why a pending day stays for a person, most decisive first. */
export const LEFT_REASONS = [
  "own",
  "not_yours",
  "posted",
  "disputed",
  "running",
  "no_shift",
  "crew",
  "device_time",
  "corrected",
  "geofence",
  "overtime",
  "no_show",
  "other",
] as const;
export type LeftReason = (typeof LEFT_REASONS)[number];

export const LEFT_REASON_TEXT: Record<LeftReason, string> = {
  own: "your own days",
  not_yours: "don't report to you",
  posted: "in a posted pay period",
  disputed: "disputed by the worker",
  running: "shift not finished",
  no_shift: "no rostered shift",
  crew: "crew clock-in by a supervisor",
  device_time: "phone time to check",
  corrected: "already corrected",
  geofence: "outside or near the site, or no location",
  overtime: "overtime",
  no_show: "no-show, no punches",
  other: "other flags",
};

/** The flags a filled day may carry: the ones filling answers, nothing else. */
const FILLABLE_FLAGS: ReadonlySet<string> = new Set([
  "late",
  "early_out",
  "no_clock_out",
  "out_without_in",
  // A clock-out with no clock-in also reads as a no-show; the punch it has is what counts.
  "no_show",
]);

const DEVICE_FLAGS = ["clock_drift", "delayed", "late_sync", "time_unverified"];
const PLACE_FLAGS = ["outside", "near", "no_location"];

export type DayOutcome =
  | { kind: "fill"; afterMinutes: number }
  | { kind: "clean" }
  | { kind: "left"; reason: LeftReason }
  /** Approved or rejected already: not on the card at all. */
  | { kind: "decided" };

const punches = (d: FillDay) => [d.inPunch, d.outPunch].filter((p): p is FillPunch => p !== null);

/** What the card does with one day. */
export function classifyFillDay(d: FillDay): DayOutcome {
  if (d.status === "approved" || d.status === "rejected") return { kind: "decided" };
  const left = (reason: LeftReason): DayOutcome => ({ kind: "left", reason });
  if (d.own) return left("own");
  if (!d.canDecide) return left("not_yours");
  if (d.posted) return left("posted");
  if (d.status !== "pending") return left("disputed");
  if (d.running) return left("running");
  if (!d.hasShift || d.exceptions.includes("no_shift")) return left("no_shift");
  const present = punches(d);
  if (d.exceptions.includes("supervisor") || present.some((p) => p.source !== "self")) {
    return left("crew");
  }
  if (d.needsReview || d.exceptions.some((e) => DEVICE_FLAGS.includes(e))) {
    return left("device_time");
  }
  if (d.exceptions.includes("corrected")) return left("corrected");
  if (
    d.exceptions.some((e) => PLACE_FLAGS.includes(e)) ||
    present.some((p) => p.geofence !== "inside")
  ) {
    return left("geofence");
  }
  if (d.exceptions.includes("overtime") || d.otMinutes > 0) return left("overtime");
  if (present.length === 0) return left("no_show");
  if (d.exceptions.some((e) => !FILLABLE_FLAGS.has(e))) return left("other");
  if (d.scheduledMinutes <= 0 || d.scheduledMinutes > 1440) return left("other");

  if (d.exceptions.length === 0 && present.length === 2) {
    return d.workedMinutes >= d.scheduledMinutes ? { kind: "clean" } : left("other");
  }
  const missingPunch = present.length === 1;
  const short = d.workedMinutes < d.scheduledMinutes;
  if (missingPunch || short) return { kind: "fill", afterMinutes: d.scheduledMinutes };
  return left("other");
}

export interface PlannedDay {
  day: FillDay;
  /** "fill" brings the day to `afterMinutes`, then approves it; "clean" approves it as it is. */
  kind: "fill" | "clean";
  afterMinutes: number;
}

export interface ClientBilling {
  clientName: string;
  /** Filled days whose Work Unit is billable (manned post or per visit). */
  billedDays: number;
  /** Their minutes once filled (what the Work Units carry). */
  billedMinutes: number;
  /** Of those, the minutes the fill adds. */
  addedMinutes: number;
  /** Billable filled days by the post's unit (shift, hour, visit). */
  byUnit: Record<string, number>;
  /** Filled days on contracts billed by the month or the job: not billed by the day. */
  notBilledDays: number;
}

export interface FillSelection {
  fills: PlannedDay[];
  cleans: PlannedDay[];
  left: Partial<Record<LeftReason, number>>;
  leftTotal: number;
  /** Filled days, the minutes they add and the minutes they carry once filled. */
  filled: { days: number; addedMinutes: number; afterMinutes: number };
  approved: { days: number; minutes: number };
  /** Per client, for filled days only, sorted by name. */
  billing: ClientBilling[];
}

const order = (a: PlannedDay, b: PlannedDay) =>
  a.day.workDate.localeCompare(b.day.workDate) ||
  a.day.workerName.localeCompare(b.day.workerName) ||
  a.day.id.localeCompare(b.day.id);

/** Sorts every pending day into filled, clean and left for a person, with the card's totals. */
export function selectFillDays(days: readonly FillDay[]): FillSelection {
  const fills: PlannedDay[] = [];
  const cleans: PlannedDay[] = [];
  const left: Partial<Record<LeftReason, number>> = {};
  for (const day of days) {
    const outcome = classifyFillDay(day);
    if (outcome.kind === "fill")
      fills.push({ day, kind: "fill", afterMinutes: outcome.afterMinutes });
    else if (outcome.kind === "clean") {
      cleans.push({ day, kind: "clean", afterMinutes: day.workedMinutes });
    } else if (outcome.kind === "left") left[outcome.reason] = (left[outcome.reason] ?? 0) + 1;
  }
  fills.sort(order);
  cleans.sort(order);

  const billing = new Map<string, ClientBilling>();
  for (const f of fills) {
    const name = f.day.clientName ?? "No client";
    const row = billing.get(name) ?? {
      clientName: name,
      billedDays: 0,
      billedMinutes: 0,
      addedMinutes: 0,
      byUnit: {},
      notBilledDays: 0,
    };
    const unit = makesWorkUnit({
      hasShift: f.day.hasShift,
      workedMinutes: f.afterMinutes,
      otMinutes: 0,
    });
    if (unit && workUnitBillable(f.day.contractType)) {
      row.billedDays += 1;
      row.billedMinutes += f.afterMinutes;
      row.addedMinutes += f.afterMinutes - f.day.workedMinutes;
      const key = f.day.postUnit ?? "shift";
      row.byUnit[key] = (row.byUnit[key] ?? 0) + 1;
    } else {
      row.notBilledDays += 1;
    }
    billing.set(name, row);
  }

  const sum = (list: PlannedDay[], fn: (p: PlannedDay) => number) =>
    list.reduce((total, p) => total + fn(p), 0);
  return {
    fills,
    cleans,
    left,
    leftTotal: Object.values(left).reduce((t, n) => t + (n ?? 0), 0),
    filled: {
      days: fills.length,
      addedMinutes: sum(fills, (p) => p.afterMinutes - p.day.workedMinutes),
      afterMinutes: sum(fills, (p) => p.afterMinutes),
    },
    approved: {
      days: fills.length + cleans.length,
      minutes: sum(fills, (p) => p.afterMinutes) + sum(cleans, (p) => p.day.workedMinutes),
    },
    billing: [...billing.values()].sort((a, b) => a.clientName.localeCompare(b.clientName)),
  };
}

/** "no-show, no punches 4 · outside or near the site, or no location 2", most decisive first. */
export function leftText(left: FillSelection["left"]): string {
  return LEFT_REASONS.filter((r) => (left[r] ?? 0) > 0)
    .map((r) => `${LEFT_REASON_TEXT[r]} ${left[r]}`)
    .join(" · ");
}

const UNIT_WORDS: Record<string, string> = {
  shift: "by the shift",
  hour: "by the hour",
  visit: "by the visit",
};

/** "3 days (2 by the shift, 1 by the hour): 24 h, 6 h 20 min of it filled". */
export function billingText(b: ClientBilling): string {
  const parts: string[] = [];
  if (b.billedDays > 0) {
    const units = Object.entries(b.byUnit)
      .sort(([a], [c]) => a.localeCompare(c))
      .map(([unit, n]) => `${n} ${UNIT_WORDS[unit] ?? unit}`);
    parts.push(
      `${days(b.billedDays)} billed (${units.join(", ")}): ${formatMinutes(b.billedMinutes)}, ${formatMinutes(b.addedMinutes)} of it filled`,
    );
  }
  if (b.notBilledDays > 0) {
    parts.push(`${days(b.notBilledDays)} on a monthly or per-job contract, not billed by the day`);
  }
  return parts.join("; ");
}

export function days(n: number): string {
  return `${n} ${n === 1 ? "day" : "days"}`;
}

/** The pin: the exact days, their punches, status and minutes, and what the card does to each. */
export function fillPinText(selection: Pick<FillSelection, "fills" | "cleans">): string {
  const rows = [...selection.fills, ...selection.cleans]
    .map((p) => ({
      id: p.day.id,
      kind: p.kind,
      after: p.afterMinutes,
      status: p.day.status,
      scheduled: p.day.scheduledMinutes,
      worked: p.day.workedMinutes,
      ot: p.day.otMinutes,
      exceptions: [...p.day.exceptions].sort(),
      review: p.day.needsReview,
      in: p.day.inPunch,
      out: p.day.outPunch,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return JSON.stringify(rows);
}
