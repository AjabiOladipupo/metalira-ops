/**
 * Lira's timesheet fill-and-approve card (slice L2.7, owner's answers of 3 Dec 2026 in
 * docs/LIRA.md "Timesheet fill-and-approve"). Pure: which pending days are filled to their
 * rota hours, which are approved as clean, and which stay for a person, with why.
 *
 * - **Incomplete** (filled): a pending day on a rostered shift with a clock-in and no clock-out,
 *   or with fewer minutes worked than the shift (late or left early). It is brought up to the
 *   shift's scheduled minutes and never past them: overtime is never added, and a day that
 *   already has overtime stays for a person.
 * - **No clock-in** (owner, 3 Dec 2026): a day with no clock-in, a clock-out only or no punches
 *   at all, is a no-show. This card never fills or approves it; it stays for the line manager to
 *   check and adjust on the screen, or to ask Lira to adjust that one day (the adjust-day card).
 * - **Clean** (decision 44, stricter than the screen's "Approve N clean"): a pending day on a
 *   rostered shift that has finished, with a clock-in and a clock-out both inside the geofence,
 *   made on the worker's own phone, and no exception at all (no late, early, missing-punch,
 *   overtime, device-time, crew or any other flag).
 * - Everything else stays pending for a person on the screen, counted by reason. A person's own
 *   days, days they can't decide, and days in a posted pay period are never touched.
 *
 * Minutes only, no money: what a day bills is priced from the rate card by the billing engine.
 * A day at one of the company's offices (slice HO.2) is filled and approved like any day but is
 * never a billing row: it makes no Work Unit and is counted only as "Office days filled".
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
  /** The rostered shift the day belongs to (null: no shift); pinned, so a re-rostered day moves. */
  shiftAssignmentId: string | null;
  /** The post the day is on (null: no shift); pinned with the shift. */
  postId: string | null;
  siteId: string | null;
  siteName: string | null;
  /** At one of the company's offices (slice HO.2): never a Work Unit, never billed. */
  office: boolean;
  /** The site's client: billing is grouped by this id (two clients can share a name). */
  clientId: string | null;
  clientName: string | null;
  contractType: string | null;
  postUnit: string | null;
  scheduledMinutes: number;
  workedMinutes: number;
  /** Slice 3.5: unpaid break minutes taken off `workedMinutes`: they don't make a day short. */
  breakMinutes?: number;
  /** Slice 3.5, "auto" mode: the break a filled day leaves out. */
  autoBreakMinutes?: number;
  /** Slice 3.5, "on site" billing: that break is billed to the client all the same. */
  billedBreakMinutes?: number;
  /** Slice 3.5: a manager recorded whether a break was taken: the day stays for the screen. */
  managerBreak?: boolean;
  /** Slice 3.5: breaks are clocked or asked here, so a filled day has none taken off. */
  breakUnchecked?: boolean;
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
  /** Slice 3.3: approved half-day leave on this day: never filled, a person checks it. */
  halfLeave?: boolean;
}

/** Why a pending day stays for a person, most decisive first. */
export const LEFT_REASONS = [
  "own",
  "not_yours",
  "posted",
  "half_leave",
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
  half_leave: "half-day leave: check by hand",
  disputed: "disputed by the worker",
  running: "shift not finished",
  no_shift: "no shift on the rota",
  crew: "crew clock-in by a supervisor",
  device_time: "phone time to check",
  corrected: "already corrected",
  geofence: "outside or near the site, or no location",
  overtime: "overtime",
  no_show: "no clock-in (no-show)",
  other: "other flags",
};

/** The flags a filled day may carry: the ones filling answers, nothing else. */
// A day with no clock-in is a no-show and is never filled (owner, 3 Dec 2026), so neither
// "out_without_in" nor "no_show" is here.
const FILLABLE_FLAGS: ReadonlySet<string> = new Set(["late", "early_out", "no_clock_out"]);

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
  if (d.halfLeave) return left("half_leave");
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
  // No clock-in (a clock-out only, or no punches at all) is a no-show: never filled here.
  if (d.inPunch === null) return left("no_show");
  if (d.exceptions.some((e) => !FILLABLE_FLAGS.has(e))) return left("other");
  if (d.scheduledMinutes <= 0 || d.scheduledMinutes > 1440) return left("other");

  // Slice 3.5: a manager's record of the break decides the day's minutes; a fill would replace it.
  if (d.managerBreak) return left("other");
  // Slice 3.5: a day with its break taken off was worked in full.
  const onSite = d.workedMinutes + (d.breakMinutes ?? 0);
  if (d.exceptions.length === 0 && present.length === 2) {
    return onSite >= d.scheduledMinutes ? { kind: "clean" } : left("other");
  }
  const missingPunch = present.length === 1;
  const short = onSite < d.scheduledMinutes;
  if (missingPunch || short) {
    const afterMinutes = d.scheduledMinutes - (d.autoBreakMinutes ?? 0);
    // Slice 3.5: a fill only ever adds minutes.
    return afterMinutes > d.workedMinutes ? { kind: "fill", afterMinutes } : left("other");
  }
  return left("other");
}

export interface PlannedDay {
  day: FillDay;
  /** "fill" brings the day to `afterMinutes`, then approves it; "clean" approves it as it is. */
  kind: "fill" | "clean";
  afterMinutes: number;
}

export interface ClientBilling {
  /** The client's id (null: a day with no client); rows are grouped by it, never by name. */
  clientId: string | null;
  /** For display only. */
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
  /** Slice 3.5: break time inside `billedMinutes` (on-site billing). */
  breakMinutes?: number;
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
  /** Per client (by id, never by name), for filled days only, sorted by name. */
  billing: ClientBilling[];
  /** Filled days at the company's offices (slice HO.2): paid, never billed. */
  officeFilled: number;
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

  // Keyed by the client's id: two clients with the same name stay two rows (review, 3 Dec 2026).
  const billing = new Map<string, ClientBilling>();
  let officeFilled = 0;
  for (const f of fills) {
    // Slice HO.2: an office day is never a billing row.
    if (f.day.office) {
      officeFilled += 1;
      continue;
    }
    const clientId = f.day.clientId;
    const key = clientId ?? "";
    const row = billing.get(key) ?? {
      clientId,
      clientName: (clientId ? f.day.clientName : null) ?? "No client",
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
      office: f.day.office,
    });
    if (unit && workUnitBillable(f.day.contractType)) {
      row.billedDays += 1;
      const back = f.day.billedBreakMinutes ?? 0;
      row.billedMinutes += f.afterMinutes + back;
      if (back > 0) row.breakMinutes = (row.breakMinutes ?? 0) + back;
      row.addedMinutes += f.afterMinutes - f.day.workedMinutes;
      const key = f.day.postUnit ?? "shift";
      row.byUnit[key] = (row.byUnit[key] ?? 0) + 1;
    } else {
      row.notBilledDays += 1;
    }
    billing.set(key, row);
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
    billing: [...billing.values()].sort(
      (a, b) =>
        a.clientName.localeCompare(b.clientName) ||
        (a.clientId ?? "").localeCompare(b.clientId ?? ""),
    ),
    officeFilled,
  };
}

/** "no clock-in (no-show) 4 · outside or near the site, or no location 2", most decisive first. */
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
      `${days(b.billedDays)} billed (${units.join(", ")}): ${formatMinutes(b.billedMinutes)}, ${formatMinutes(b.addedMinutes)} of it filled${b.breakMinutes ? `, ${formatMinutes(b.breakMinutes)} of it break billed as time on site` : ""}`,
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

/**
 * The pin: the exact days, their punches, status and minutes, what the card does to each, and
 * what decides their billing (contract type, the post's unit, client and site).
 */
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
      contractType: p.day.contractType,
      postUnit: p.day.postUnit,
      clientId: p.day.clientId,
      siteId: p.day.siteId,
      office: p.day.office,
      shiftAssignmentId: p.day.shiftAssignmentId,
      postId: p.day.postId,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return JSON.stringify(rows);
}

/**
 * What the card showed for one day, as the database compares it immediately before writing it
 * (public.lira_fill_approve_day, under the worker's lock): any difference refuses the day.
 */
export interface PinnedDay {
  status: string;
  scheduled_minutes: number;
  worked_minutes: number;
  ot_minutes: number;
  needs_review: boolean;
  exceptions: string[];
  in_punch_id: string | null;
  out_punch_id: string | null;
  shift_assignment_id: string | null;
  post_id: string | null;
}

export function pinnedDayOf(day: FillDay): PinnedDay {
  return {
    status: day.status,
    scheduled_minutes: day.scheduledMinutes,
    worked_minutes: day.workedMinutes,
    ot_minutes: day.otMinutes,
    needs_review: day.needsReview,
    exceptions: [...day.exceptions].sort(),
    in_punch_id: day.inPunch?.id ?? null,
    out_punch_id: day.outPunch?.id ?? null,
    shift_assignment_id: day.shiftAssignmentId,
    post_id: day.postId,
  };
}
