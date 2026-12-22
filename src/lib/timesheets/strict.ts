/**
 * Lira's strictly clean days card (slice L2.15, owner decision 44 of 3 Dec 2026: "no flags at
 * all"). Pure: which pending days the card approves, grouped by site, and which stay for a person
 * on the Timesheets screen, counted by reason.
 *
 * A day is approved only when `isStrictlyCleanLine` passes (src/lib/timesheets/approval.ts) and
 * it is the asker's to decide: never their own day, never a day of someone who doesn't report to
 * them, never a day in a posted pay period. Crew clock-ins are never clean (owner's answer 1).
 * Nothing is filled or corrected here: that is the fill-and-approve card (L2.7).
 *
 * Minutes only, no money: what an approved day bills is priced later by the billing engine. A day
 * at one of the company's offices (slice HO.2) makes no Work Unit and is never billed.
 */

import { isStrictlyCleanLine, makesWorkUnit, workUnitBillable } from "./approval";
import { pinnedDayOf, type FillDay } from "./fill";

/** Why a pending day stays for a person, most decisive first. */
export const STRICT_LEFT_REASONS = [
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
  "no_show",
  "no_clock_out",
  "overtime",
  "late",
  "early_out",
  "other",
] as const;
export type StrictLeftReason = (typeof STRICT_LEFT_REASONS)[number];

export const STRICT_LEFT_TEXT: Record<StrictLeftReason, string> = {
  own: "your own days",
  not_yours: "don't report to you",
  posted: "in a posted pay period",
  disputed: "disputed by the worker",
  running: "shift not finished",
  no_shift: "no shift on the rota",
  crew: "crew clock-in by a supervisor",
  device_time: "phone time to check",
  corrected: "already corrected",
  geofence: "outside or near the site, or no location",
  no_show: "no clock-in",
  no_clock_out: "no clock-out",
  overtime: "overtime",
  late: "late",
  early_out: "left early",
  other: "other flags",
};

const DEVICE_FLAGS = ["clock_drift", "delayed", "late_sync", "time_unverified"];
const PLACE_FLAGS = ["outside", "near", "no_location"];

export type StrictOutcome =
  | { kind: "clean" }
  | { kind: "left"; reason: StrictLeftReason }
  /** Approved or rejected already: not on the card at all. */
  | { kind: "decided" };

/** What the strictly clean card does with one day. */
export function classifyStrictDay(d: FillDay): StrictOutcome {
  if (d.status === "approved" || d.status === "rejected") return { kind: "decided" };
  const left = (reason: StrictLeftReason): StrictOutcome => ({ kind: "left", reason });
  if (d.own) return left("own");
  if (!d.canDecide) return left("not_yours");
  if (d.posted) return left("posted");
  if (d.status !== "pending") return left("disputed");
  if (d.running) return left("running");
  if (!d.hasShift || d.exceptions.includes("no_shift")) return left("no_shift");
  const present = [d.inPunch, d.outPunch].filter((p) => p !== null);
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
  if (
    d.inPunch === null ||
    d.exceptions.includes("no_show") ||
    d.exceptions.includes("out_without_in")
  ) {
    return left("no_show");
  }
  if (d.outPunch === null || d.exceptions.includes("no_clock_out")) return left("no_clock_out");
  if (d.exceptions.includes("overtime") || d.otMinutes > 0) return left("overtime");
  if (d.exceptions.includes("late")) return left("late");
  if (d.exceptions.includes("early_out")) return left("early_out");
  // The one test that decides: anything it doesn't pass stays for a person.
  return isStrictlyCleanLine(d) ? { kind: "clean" } : left("other");
}

export interface StrictSite {
  /** The site's id (null: a day with no site); days are grouped by it, never by name. */
  siteId: string | null;
  siteName: string;
  office: boolean;
  days: number;
  minutes: number;
  /** Days whose Work Unit is billable (manned post or per visit). */
  billable: number;
  /** Days whose Work Unit is billed with a monthly or per-job contract. */
  withContract: number;
}

export interface StrictSelection {
  cleans: FillDay[];
  bySite: StrictSite[];
  left: Partial<Record<StrictLeftReason, number>>;
  leftTotal: number;
  approved: { days: number; minutes: number };
  workUnits: { billable: number; withContract: number; office: number };
}

const order = (a: FillDay, b: FillDay) =>
  a.workDate.localeCompare(b.workDate) ||
  a.workerName.localeCompare(b.workerName) ||
  a.id.localeCompare(b.id);

/** Sorts every pending day into approved (strictly clean) and left for a person, with totals. */
export function selectStrictDays(days: readonly FillDay[]): StrictSelection {
  const cleans: FillDay[] = [];
  const left: Partial<Record<StrictLeftReason, number>> = {};
  for (const day of days) {
    const outcome = classifyStrictDay(day);
    if (outcome.kind === "clean") cleans.push(day);
    else if (outcome.kind === "left") left[outcome.reason] = (left[outcome.reason] ?? 0) + 1;
  }
  cleans.sort(order);
  const sites = new Map<string, StrictSite>();
  const workUnits = { billable: 0, withContract: 0, office: 0 };
  for (const d of cleans) {
    const key = d.siteId ?? "";
    const row = sites.get(key) ?? {
      siteId: d.siteId,
      siteName: d.siteName ?? "No site",
      office: d.office,
      days: 0,
      minutes: 0,
      billable: 0,
      withContract: 0,
    };
    row.days += 1;
    row.minutes += d.workedMinutes;
    if (d.office) {
      workUnits.office += 1;
    } else if (
      makesWorkUnit({ hasShift: d.hasShift, workedMinutes: d.workedMinutes, otMinutes: 0 })
    ) {
      if (workUnitBillable(d.contractType)) {
        row.billable += 1;
        workUnits.billable += 1;
      } else {
        row.withContract += 1;
        workUnits.withContract += 1;
      }
    }
    sites.set(key, row);
  }
  return {
    cleans,
    bySite: [...sites.values()].sort(
      (a, b) =>
        a.siteName.localeCompare(b.siteName) || (a.siteId ?? "").localeCompare(b.siteId ?? ""),
    ),
    left,
    leftTotal: Object.values(left).reduce((t, n) => t + (n ?? 0), 0),
    approved: {
      days: cleans.length,
      minutes: cleans.reduce((t, d) => t + d.workedMinutes, 0),
    },
    workUnits,
  };
}

/** "no clock-out 12 · late 9 · outside or near the site, or no location 6", most decisive first. */
export function strictLeftText(left: StrictSelection["left"]): string {
  return STRICT_LEFT_REASONS.filter((r) => (left[r] ?? 0) > 0)
    .map((r) => `${STRICT_LEFT_TEXT[r]} ${left[r]}`)
    .join(" · ");
}

/**
 * The pin: the exact days the card approves, as they were when it was made (status, minutes,
 * flags, punches, shift and post), and what decides their billing (contract type, client, site).
 */
export function strictPinText(selection: Pick<StrictSelection, "cleans">): string {
  const rows = selection.cleans
    .map((d) => ({
      id: d.id,
      day: pinnedDayOf(d),
      contractType: d.contractType,
      postUnit: d.postUnit,
      clientId: d.clientId,
      siteId: d.siteId,
      office: d.office,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return JSON.stringify(rows);
}
