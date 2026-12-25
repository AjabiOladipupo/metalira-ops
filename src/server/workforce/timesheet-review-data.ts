import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { addDays, todayIn } from "@/lib/dates";
import {
  cleanLineIds,
  type ContractType,
  type DecisionKind,
  type LineStatus,
} from "@/lib/timesheets/approval";
import { periodFor, periodStart } from "@/lib/timesheets/minutes";
import type { Database } from "@/types/db";

import { loadTimesheetSettings, refreshTimesheetRange } from "./timesheets-data";

/**
 * Reads for the timesheet screen and the worker's hours (slice 4.3). Both go through definer
 * reads that check the caller (public.timesheet_review_days: owner, admin, hr and ops_manager
 * every day, a line manager their reportees'; public.my_timesheet_days: the worker's own). They
 * carry names, sites, minutes and punch times; never a location, a phone number or money.
 *
 * Opening the screen refreshes the period it shows first (must-do 5), so nobody waits for the
 * 04:00 cron; a refresh that fails is logged by code and the screen still shows what is stored.
 */

type Client = SupabaseClient<Database>;

/** A SQLSTATE from refreshTimesheetRange's error, else the error's name: never its message. */
function errorCode(error: unknown): string {
  if (!(error instanceof Error)) return "unknown";
  return /\(([0-9A-Z]{5})\)/.exec(error.message)?.[1] ?? error.name;
}

export const periodInput = z.object({
  /** Any day in the pay period wanted; today when left out. */
  period: z.iso.date("Choose a period").optional(),
});

export interface ReviewPunch {
  id: string;
  recordedAt: string;
  deviceTime: string;
  receivedAt: string;
  timeSource: string;
  driftSeconds: number | null;
  distanceM: number | null;
  accuracyM: number | null;
  geofence: string | null;
  source: "self" | "supervisor";
  hasSelfie: boolean;
  /** Made on a shared clock-in tablet (slice 3.4). A label only: the rules read `source`. */
  onTablet?: boolean;
}

export interface ReviewDay {
  id: string;
  workerId: string;
  workerName: string;
  staffId: string | null;
  workDate: string;
  status: LineStatus;
  hasShift: boolean;
  /**
   * At one of the company's offices (slice HO.2): an office shift, or an office day with no
   * shift. Paid like any day; never a Work Unit, never billed.
   */
  office: boolean;
  siteId: string | null;
  siteName: string | null;
  postName: string | null;
  postUnit: string | null;
  contractType: ContractType | null;
  billable: boolean | null;
  startsAt: string | null;
  endsAt: string | null;
  scheduledMinutes: number;
  workedMinutes: number;
  lateMinutes: number;
  earlyMinutes: number;
  otMinutes: number;
  exceptions: string[];
  needsReview: boolean;
  clean: boolean;
  running: boolean;
  canDecide: boolean;
  canReopen: boolean;
  workUnitId: string | null;
  inPunch: ReviewPunch | null;
  outPunch: ReviewPunch | null;
  lastDecision: DecisionKind | null;
  lastDecisionReason: string | null;
  lastDecisionAt: string | null;
  lastCorrectionReason: string | null;
  corrections: number;
}

export type ReviewRow = Database["public"]["Functions"]["timesheet_review_days"]["Returns"][number];

const n = (v: unknown): number | null => (typeof v === "number" ? v : null);
const s = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

function punchOf(row: ReviewRow, side: "in" | "out"): ReviewPunch | null {
  const r = row as unknown as Record<string, unknown>;
  const id = s(r[`${side}_punch_id`]);
  if (!id) return null;
  return {
    id,
    recordedAt: String(r[`${side}_recorded_at`] ?? ""),
    deviceTime: String(r[`${side}_device_time`] ?? ""),
    receivedAt: String(r[`${side}_received_at`] ?? ""),
    timeSource: String(r[`${side}_time_source`] ?? ""),
    driftSeconds: n(r[`${side}_drift_seconds`]),
    distanceM: n(r[`${side}_distance_m`]),
    accuracyM: n(r[`${side}_accuracy_m`]),
    geofence: s(r[`${side}_geofence`]),
    source: r[`${side}_source`] === "supervisor" ? "supervisor" : "self",
    hasSelfie: r[`${side}_has_selfie`] === true,
  };
}

export function toReviewDay(row: ReviewRow, offices?: ReadonlySet<string>): ReviewDay {
  const r = row as unknown as Record<string, unknown>;
  const siteId = s(r.site_id);
  return {
    id: row.line_id,
    workerId: row.worker_id,
    workerName: s(r.worker_name) ?? "Unnamed",
    staffId: s(r.staff_id),
    workDate: row.work_date,
    status: row.status as LineStatus,
    hasShift: s(r.shift_assignment_id) !== null,
    office: siteId !== null && (offices?.has(siteId) ?? false),
    siteId,
    siteName: s(r.site_name),
    postName: s(r.post_name),
    postUnit: s(r.post_unit),
    contractType: s(r.contract_type) as ContractType | null,
    billable: typeof r.billable === "boolean" ? r.billable : null,
    startsAt: s(r.starts_at),
    endsAt: s(r.ends_at),
    scheduledMinutes: row.scheduled_minutes,
    workedMinutes: row.worked_minutes,
    lateMinutes: row.late_minutes,
    earlyMinutes: row.early_minutes,
    otMinutes: row.ot_minutes,
    exceptions: (row.exceptions ?? []).map(String),
    needsReview: row.needs_review === true,
    clean: row.clean === true,
    running: row.running === true,
    canDecide: row.can_decide === true,
    canReopen: row.can_reopen === true,
    workUnitId: s(r.work_unit_id),
    inPunch: punchOf(row, "in"),
    outPunch: punchOf(row, "out"),
    lastDecision: s(r.last_decision) as DecisionKind | null,
    lastDecisionReason: s(r.last_decision_reason),
    lastDecisionAt: s(r.last_decision_at),
    lastCorrectionReason: s(r.last_correction_reason),
    corrections: Number(r.corrections ?? 0),
  };
}

export interface TimesheetReview {
  timeZone: string;
  today: string;
  period: { start: string; end: string };
  days: ReviewDay[];
  /** False when the refresh on open failed; the days are what was stored. */
  refreshed: boolean;
}

/** The company's offices (slice 6.11), to mark office days "Office · not billed" (slice HO.2). */
export async function loadOfficeSiteIds(
  supabase: Client,
  organisationId: string,
): Promise<Set<string>> {
  // Every office, page by page (money review L2): a missed office would read as billable.
  const ids = new Set<string>();
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("sites")
      .select("id")
      .eq("organisation_id", organisationId)
      .eq("kind", "office")
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`Could not read offices (${error.code})`);
    for (const row of data ?? []) ids.add(row.id);
    if ((data ?? []).length < PAGE) return ids;
  }
}

const ROWS_AN_ANSWER = 1000;
const DAYS_A_READ = 7;

/**
 * Every day of the period (slice 13.10). One answer holds 1,000 rows at most, and a total made from
 * the first ones only would be wrong without saying so. The function works its answer out whole
 * each time it is asked, so the period is read a week at a time, side by side: every day is worked
 * out once. Only a week with more than 1,000 days is read page by page.
 */
export async function loadReviewRows(
  supabase: Client,
  organisationId: string,
  period: { start: string; end: string },
  /** How the caller words a refusal (a screen's message); a plain error otherwise. */
  refused: (error: PostgrestError) => never = (error) => {
    throw new Error(`Could not read timesheet days (${error.code})`);
  },
): Promise<ReviewRow[]> {
  const weeks: { from: string; to: string }[] = [];
  for (let from = period.start; from <= period.end; from = addDays(from, DAYS_A_READ)) {
    const to = addDays(from, DAYS_A_READ - 1);
    weeks.push({ from, to: to < period.end ? to : period.end });
  }
  const read = async (week: { from: string; to: string }) => {
    // By id: a day decided between two pages never appears twice.
    const rows = new Map<string, ReviewRow>();
    for (let start = 0; ; start += ROWS_AN_ANSWER) {
      const { data, error } = await supabase
        .rpc("timesheet_review_days", {
          p_organisation_id: organisationId,
          p_from: week.from,
          p_to: week.to,
        })
        .order("work_date")
        .order("line_id")
        .range(start, start + ROWS_AN_ANSWER - 1);
      if (error) return refused(error);
      for (const row of data) rows.set(row.line_id, row);
      if (data.length < ROWS_AN_ANSWER) return [...rows.values()];
    }
  };
  return (await Promise.all(weeks.map(read))).flat();
}

/**
 * The pay period holding `date` (today when left out): refreshed up to today, then read. The
 * days are sorted for the list: undecided first (disputed, then flagged, then needs review,
 * then clean), then decided, each by date and name.
 */
export async function loadTimesheetReview(
  supabase: Client,
  organisationId: string,
  date?: string,
): Promise<TimesheetReview> {
  const settings = await loadTimesheetSettings(supabase, organisationId);
  const today = todayIn(settings.timeZone);
  const period = periodFor(date ?? today, settings.payCycleStartDay);
  let refreshed = true;
  if (period.start <= today) {
    const to = period.end < today ? period.end : today;
    try {
      await refreshTimesheetRange(supabase, organisationId, period.start, to);
    } catch (error) {
      refreshed = false;
      console.error("timesheets.refresh_on_open_failed:", errorCode(error));
    }
  }
  const [rows, offices, onTablet] = await Promise.all([
    loadReviewRows(supabase, organisationId, period),
    loadOfficeSiteIds(supabase, organisationId),
    loadTabletPunchIds(supabase, organisationId, period.start),
  ]);
  const days = rows.map((row) => markTabletPunches(toReviewDay(row, offices), onTablet));
  days.sort(reviewOrder);
  return { timeZone: settings.timeZone, today, period, days, refreshed };
}

/** The punches made on a shared tablet since a day (slice 3.4), read page by page. */
async function loadTabletPunchIds(
  supabase: Client,
  organisationId: string,
  from: string,
): Promise<Set<string>> {
  const ids = new Set<string>();
  const since = `${addDays(from, -1)}T00:00:00Z`;
  for (let start = 0; ; start += ROWS_AN_ANSWER) {
    const { data, error } = await supabase
      .from("tablet_punches")
      .select("punch_id")
      .eq("organisation_id", organisationId)
      .gte("created_at", since)
      .order("punch_id")
      .range(start, start + ROWS_AN_ANSWER - 1);
    if (error) throw new Error(`Could not read tablet punches (${error.code})`);
    for (const row of data) ids.add(row.punch_id);
    if (data.length < ROWS_AN_ANSWER) return ids;
  }
}

function markTabletPunches(day: ReviewDay, onTablet: ReadonlySet<string>): ReviewDay {
  const mark = (p: ReviewPunch | null): ReviewPunch | null =>
    p && onTablet.has(p.id) ? { ...p, onTablet: true } : p;
  return { ...day, inPunch: mark(day.inPunch), outPunch: mark(day.outPunch) };
}

/** Undecided first (disputed, flagged, needs review, clean), then decided; by date and name. */
export function reviewRank(
  day: Pick<ReviewDay, "status" | "clean" | "needsReview" | "exceptions">,
) {
  if (day.status === "disputed") return 0;
  if (day.status === "pending") {
    if (day.needsReview) return 1;
    if (!day.clean) return 2;
    return 3;
  }
  if (day.exceptions.includes("late_punch_after_decision")) return 4;
  return 5;
}

function reviewOrder(a: ReviewDay, b: ReviewDay): number {
  return (
    reviewRank(a) - reviewRank(b) ||
    a.workDate.localeCompare(b.workDate) ||
    a.workerName.localeCompare(b.workerName) ||
    a.id.localeCompare(b.id)
  );
}

export interface ReviewSummary {
  periodStart: string;
  periodEnd: string;
  days: number;
  /** Pending or disputed days the caller may decide. */
  toDecide: number;
  /** Of those, the ones "Approve N clean" takes. */
  clean: number;
  flagged: number;
  needsReview: number;
  disputed: number;
  approved: number;
  rejected: number;
  /** Decided days a punch arrived after (Reopen to count it). */
  latePunches: number;
  workedMinutes: number;
  otMinutes: number;
  /** Approved days that made a Work Unit, and how many of those are billable. */
  workUnits: number;
  billableWorkUnits: number;
}

/** Counts only (Lira's compact read): no names, ids or personal data. */
export function summariseReview(review: Pick<TimesheetReview, "period" | "days">): ReviewSummary {
  const days = review.days;
  const open = days.filter((d) => d.status === "pending" || d.status === "disputed");
  const mine = open.filter((d) => d.canDecide);
  const approvedWithUnit = days.filter((d) => d.status === "approved" && d.workUnitId);
  return {
    periodStart: review.period.start,
    periodEnd: review.period.end,
    days: days.length,
    toDecide: mine.length,
    clean: cleanLineIds(days).length,
    flagged: open.filter((d) => d.status === "pending" && !d.clean && !d.needsReview).length,
    needsReview: open.filter((d) => d.needsReview).length,
    disputed: open.filter((d) => d.status === "disputed").length,
    approved: days.filter((d) => d.status === "approved").length,
    rejected: days.filter((d) => d.status === "rejected").length,
    latePunches: days.filter((d) => d.exceptions.includes("late_punch_after_decision")).length,
    workedMinutes: days.reduce((sum, d) => sum + d.workedMinutes, 0),
    otMinutes: days.reduce((sum, d) => sum + d.otMinutes, 0),
    workUnits: approvedWithUnit.length,
    billableWorkUnits: approvedWithUnit.filter((d) => d.billable === true).length,
  };
}

/** Lira's read: the period's counts, refreshed like the screen. */
export async function loadReviewSummary(
  supabase: Client,
  organisationId: string,
  date?: string,
): Promise<ReviewSummary> {
  return summariseReview(await loadTimesheetReview(supabase, organisationId, date));
}

export interface MyDay {
  id: string;
  workDate: string;
  status: LineStatus;
  siteName: string | null;
  postName: string | null;
  startsAt: string | null;
  endsAt: string | null;
  inAt: string | null;
  outAt: string | null;
  scheduledMinutes: number;
  workedMinutes: number;
  lateMinutes: number;
  earlyMinutes: number;
  otMinutes: number;
  exceptions: string[];
  lastDecision: DecisionKind | null;
  lastDecisionReason: string | null;
  lastCorrectionReason: string | null;
  canDispute: boolean;
  /** Slice 3.5: unpaid break minutes already taken off the minutes above. */
  breakMinutes?: number;
}

export interface MyHours {
  timeZone: string;
  period: { start: string; end: string };
  days: MyDay[];
}

/**
 * The worker's days in the pay period holding `date` (today when left out), refreshed first
 * with their own session (the database narrows it to them and caps it at 35 days).
 */
export async function loadMyHours(
  supabase: Client,
  organisationId: string,
  date?: string,
  /**
   * Slice MC.2: the records to refresh first. A linked manager's page names its own record, so a
   * manager role that may refresh others (HR, an ops manager) refreshes only its own days here.
   */
  refreshWorkerIds?: string[],
): Promise<MyHours> {
  const settings = await loadTimesheetSettings(supabase, organisationId);
  const today = todayIn(settings.timeZone);
  const period = periodFor(date ?? today, settings.payCycleStartDay);
  if (period.start <= today) {
    const to = period.end < today ? period.end : today;
    await refreshTimesheetRange(supabase, organisationId, period.start, to, refreshWorkerIds).catch(
      (error) => {
        console.error("timesheets.my_refresh_failed:", errorCode(error));
      },
    );
  }
  const { data, error } = await supabase.rpc("my_timesheet_days", {
    p_organisation_id: organisationId,
    p_from: period.start,
    p_to: period.end,
  });
  if (error) throw new Error(`Could not read your hours (${error.code})`);
  const breaks = await supabase.rpc("my_break_days", {
    p_organisation_id: organisationId,
    p_from: period.start,
    p_to: period.end,
  });
  if (breaks.error) console.error("timesheets.my_breaks_failed:", breaks.error.code);
  const breakOf = new Map((breaks.data ?? []).map((b) => [b.line_id, b.break_minutes]));
  const days = (data ?? []).map((row): MyDay => {
    const r = row as unknown as Record<string, unknown>;
    return {
      id: row.line_id,
      workDate: row.work_date,
      status: row.status as LineStatus,
      siteName: s(r.site_name),
      postName: s(r.post_name),
      startsAt: s(r.starts_at),
      endsAt: s(r.ends_at),
      inAt: s(r.in_recorded_at),
      outAt: s(r.out_recorded_at),
      scheduledMinutes: row.scheduled_minutes,
      workedMinutes: row.worked_minutes,
      lateMinutes: row.late_minutes,
      earlyMinutes: row.early_minutes,
      otMinutes: row.ot_minutes,
      exceptions: (row.exceptions ?? []).map(String),
      lastDecision: s(r.last_decision) as DecisionKind | null,
      lastDecisionReason: s(r.last_decision_reason),
      lastCorrectionReason: s(r.last_correction_reason),
      canDispute: row.can_dispute === true,
      ...(breakOf.has(row.line_id) ? { breakMinutes: breakOf.get(row.line_id)! } : {}),
    };
  });
  return { timeZone: settings.timeZone, period, days };
}

/** The pay periods a picker offers: this one and the 5 before it, newest first. */
export function recentPeriods(today: string, startDay: number, count = 6): string[] {
  const out: string[] = [];
  let start = periodStart(today, startDay);
  for (let i = 0; i < count; i += 1) {
    out.push(start);
    const [y, m] = start.split("-").map(Number) as [number, number];
    const prev = new Date(Date.UTC(y, m - 2, 1));
    start = periodStart(
      `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, "0")}-28`,
      startDay,
    );
  }
  return out;
}
