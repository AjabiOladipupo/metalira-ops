import "server-only";

import type { PostgrestError } from "@supabase/supabase-js";

import { canSeeArea, hasAnyPack, type Access } from "@/lib/access";
import { addDays } from "@/lib/dates";
import { periodFor } from "@/lib/timesheets/minutes";
import { MutationError, type MutationContext } from "@/server/identity/mutate";
import { fromLeaveDbError } from "@/server/people/leave-setup";
import {
  loadCalendar,
  loadHolidays,
  loadLeaveSetup,
  previewApplyPreset,
  previewCopyHolidays,
  previewEntitlementVersion,
  type EntitlementChangeResult,
  type HolidayCopyResult,
  type LeaveTypeRow,
  type PresetResult,
} from "@/server/people/leave-setup-data";
import type { EntitlementVersionInput } from "@/server/people/leave-setup-schemas";
import {
  runCorrectionPreview,
  type CorrectionPreview,
} from "@/server/workforce/timesheet-approval";
import { loadTimesheetSettings } from "@/server/workforce/timesheets-data";

import { loadPostedDays } from "./hr-card-data";

/**
 * What the RP.HR-2 cards read (docs/LIRA.md "What RP.HR-2 built"): staff ID corrections, the
 * company calendar, leave setup, and what a calendar or leave change does to pay. Each reads with
 * the person's own client, under their own row-level security, never the secret key. The previews
 * (./hr2-card-previews.ts) and the cards (src/server/lira/hr2-cards.ts) read through these
 * functions only, so a unit test stands in for the database in one place.
 *
 * None of them selects a phone, email, NIN, BVN, bank account, RSA PIN, selfie or location.
 */

type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

function failed(what: string, cause: unknown): never {
  throw new MutationError("failed", `Could not read ${what}.`, {}, { cause });
}

// ---------------------------------------------------------------------------------------------
// Staff ID corrections
// ---------------------------------------------------------------------------------------------

export interface StaffIdState {
  workerId: string;
  name: string;
  staffId: string;
  status: string;
  /** The correction waiting for a second person, if any. */
  pending: {
    id: string;
    oldStaffId: string;
    newStaffId: string;
    requestedBy: string;
    createdAt: string;
  } | null;
}

/** One employee's staff ID and the correction waiting on it, as the person reads them. */
export async function loadStaffIdState(
  ctx: ReadCtx,
  workerId: string,
): Promise<StaffIdState | null> {
  const [worker, pending] = await Promise.all([
    ctx.supabase
      .from("workers")
      .select("id, first_name, last_name, staff_id, status")
      .eq("organisation_id", ctx.organisationId)
      .eq("id", workerId)
      .maybeSingle(),
    ctx.supabase
      .from("staff_id_corrections")
      .select("id, old_staff_id, new_staff_id, requested_by, created_at")
      .eq("organisation_id", ctx.organisationId)
      .eq("worker_id", workerId)
      .eq("status", "pending")
      .limit(2),
  ]);
  if (worker.error) failed("the employee", worker.error);
  if (pending.error) failed("the staff ID corrections", pending.error);
  if (!worker.data) return null;
  const p = pending.data?.[0];
  return {
    workerId: worker.data.id,
    name: `${worker.data.first_name} ${worker.data.last_name}`.trim(),
    staffId: worker.data.staff_id,
    status: worker.data.status,
    pending: p
      ? {
          id: p.id,
          oldStaffId: p.old_staff_id,
          newStaffId: p.new_staff_id,
          requestedBy: p.requested_by,
          createdAt: p.created_at,
        }
      : null,
  };
}

export interface StaffIdCorrectionRow {
  id: string;
  workerId: string;
  name: string;
  oldStaffId: string;
  newStaffId: string;
  status: string;
  requestedBy: string;
}

/** One staff ID correction by its id, with the employee's name. */
export async function loadStaffIdCorrection(
  ctx: ReadCtx,
  correctionId: string,
): Promise<StaffIdCorrectionRow | null> {
  const { data, error } = await ctx.supabase
    .from("staff_id_corrections")
    .select("id, worker_id, old_staff_id, new_staff_id, status, requested_by")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", correctionId)
    .maybeSingle();
  if (error) failed("the staff ID correction", error);
  if (!data) return null;
  const { data: worker, error: workerError } = await ctx.supabase
    .from("workers")
    .select("first_name, last_name")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", data.worker_id)
    .maybeSingle();
  if (workerError) failed("the employee", workerError);
  return {
    id: data.id,
    workerId: data.worker_id,
    name: worker ? `${worker.first_name} ${worker.last_name}`.trim() : "An employee",
    oldStaffId: data.old_staff_id,
    newStaffId: data.new_staff_id,
    status: data.status,
    requestedBy: data.requested_by,
  };
}

// ---------------------------------------------------------------------------------------------
// The company calendar and pay periods
// ---------------------------------------------------------------------------------------------

export interface CalendarState {
  today: string;
  workDays: number[];
  payCycleStartDay: number;
  timeZone: string;
}

export async function loadCalendarState(ctx: ReadCtx): Promise<CalendarState> {
  try {
    const [calendar, settings] = await Promise.all([
      loadCalendar(ctx.supabase, ctx.organisationId),
      loadTimesheetSettings(ctx.supabase, ctx.organisationId),
    ]);
    return {
      today: calendar.today,
      workDays: calendar.workDays,
      payCycleStartDay: settings.payCycleStartDay,
      timeZone: settings.timeZone,
    };
  } catch (error) {
    failed("the company calendar", error);
  }
}

/** The live holiday on a date, if any (one at most: the database keeps one a date). */
export async function loadHolidayOn(
  ctx: ReadCtx,
  date: string,
): Promise<{ id: string; date: string; name: string } | null> {
  try {
    const { live } = await loadHolidays(ctx.supabase, ctx.organisationId, Number(date.slice(0, 4)));
    const found = live.find((h) => h.date === date);
    return found ? { id: found.id, date: found.date, name: found.name } : null;
  } catch (error) {
    failed("the holidays", error);
  }
}

/** One holiday by its id, live or removed. */
export async function loadHoliday(
  ctx: ReadCtx,
  holidayId: string,
): Promise<{ id: string; date: string; name: string; removed: boolean } | null> {
  const { data, error } = await ctx.supabase
    .from("public_holidays")
    .select("id, holiday_date, name, removed_at")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", holidayId)
    .maybeSingle();
  if (error) failed("the holiday", error);
  return data
    ? { id: data.id, date: data.holiday_date, name: data.name, removed: data.removed_at !== null }
    : null;
}

/** A year's live holidays. */
export async function loadYearHolidays(
  ctx: ReadCtx,
  year: number,
): Promise<{ id: string; date: string; name: string }[]> {
  try {
    const { live } = await loadHolidays(ctx.supabase, ctx.organisationId, year);
    return live.map((h) => ({ id: h.id, date: h.date, name: h.name }));
  } catch (error) {
    failed("the holidays", error);
  }
}

/** Who may see pay runs on screen (payroll_runs is read by these packs only, RLS). */
export const PAY_RUN_READERS = ["owner", "hr", "finance"] as const;

export interface PayState {
  /** The pay periods the dates fall in, earliest first. */
  periods: { start: string; end: string }[];
  /** Dates of those asked that are in a paid pay period (an approved or released run). */
  posted: string[];
  /** Runs in review or approved whose period holds one of the dates. */
  locked: { start: string; end: string; status: string }[];
  /** Draft regular runs whose period holds one of the dates: worked out again when recalculated. */
  drafts: number;
}

/**
 * What the pay side looks like for some dates: their pay periods, which dates are already paid,
 * and the runs in review, approved or in draft for those periods. A string when Lira can't tell:
 * the person can't see pay runs (an admin), or a read failed. Callers refuse on a string.
 */
export async function loadPayState(
  ctx: ReadCtx & { access?: Access },
  dates: readonly string[],
  payCycleStartDay: number,
): Promise<PayState | string> {
  const cant =
    "Lira couldn't check the pay runs for those dates. Make this change on Settings > Leave.";
  // A custom role that hides Payroll reads no pay runs (CR.4's restrictive read policy): an
  // empty answer would look like "nothing in review", so it is refused the same way.
  if (
    !ctx.access ||
    !hasAnyPack(ctx.access, PAY_RUN_READERS) ||
    !canSeeArea(ctx.access, "payroll")
  ) {
    return "Your role can't see pay runs, so Lira can't check what this does to pay. Make this change on Settings > Leave.";
  }
  if (dates.length === 0) return { periods: [], posted: [], locked: [], drafts: 0 };
  const sorted = [...new Set(dates)].sort();
  const byStart = new Map<string, { start: string; end: string }>();
  for (const d of sorted) {
    const p = periodFor(d, payCycleStartDay);
    byStart.set(p.start, p);
  }
  const periods = [...byStart.values()].sort((a, b) => (a.start < b.start ? -1 : 1));
  if (periods.length > 13) return cant;
  const first = sorted[0]!;
  const last = sorted.at(-1)!;
  // The posted-days read takes at most 63 days at a time.
  const posted = new Set<string>();
  for (let from = first; from <= last; from = addDays(from, 63)) {
    const to = addDays(from, 62) < last ? addDays(from, 62) : last;
    const got = await loadPostedDays(ctx, from, to);
    if (got === null) return cant;
    for (const d of got) posted.add(d);
  }
  // Runs of any kind (regular, off-cycle, final pay) whose period overlaps the dates (money
  // review L2): a run covering one of them is matched, whatever its start.
  const { data, error } = await ctx.supabase
    .from("payroll_runs")
    .select("period_start, period_end, status, kind, discarded_at")
    .eq("organisation_id", ctx.organisationId)
    .lte("period_start", last)
    .gte("period_end", first)
    .in("status", ["draft", "review", "approved"])
    .limit(500);
  if (error) return cant;
  const covers = (r: { period_start: string; period_end: string }) =>
    sorted.some((d) => r.period_start <= d && d <= r.period_end);
  // Slice PR.1: a discarded draft (regular or off-cycle) holds nothing.
  const runs = (data ?? []).filter((r) => !r.discarded_at && covers(r));
  return {
    periods,
    posted: sorted.filter((d) => posted.has(d)),
    locked: runs
      .filter((r) => r.status === "review" || r.status === "approved")
      .map((r) => ({ start: r.period_start, end: r.period_end, status: r.status }))
      .sort((a, b) => (a.start < b.start ? -1 : 1)),
    drafts: runs.filter((r) => r.status === "draft" && r.kind === "regular").length,
  };
}

export interface RunsWaiting {
  /** Regular runs in review or approved, of any period: not released yet. */
  locked: { start: string; end: string; status: string }[];
  /** Regular draft runs of any period, earliest first. */
  drafts: { start: string; end: string; offCycle: boolean }[];
}

/**
 * Every regular or off-cycle run not yet released, whatever its period (money review M1 and its
 * re-review; discarded off-cycle runs left out): the working week
 * isn't versioned, and payroll reads its current value each time a run is worked out, so a
 * change reaches every run until it is released. A string when Lira can't tell (as loadPayState).
 */
export async function loadRunsWaiting(
  ctx: ReadCtx & { access?: Access },
): Promise<RunsWaiting | string> {
  if (
    !ctx.access ||
    !hasAnyPack(ctx.access, PAY_RUN_READERS) ||
    !canSeeArea(ctx.access, "payroll")
  ) {
    return "Your role can't see pay runs, so Lira can't check what this does to pay. Make this change on Settings > Leave.";
  }
  const { data, error } = await ctx.supabase
    .from("payroll_runs")
    .select("period_start, period_end, status, kind")
    .eq("organisation_id", ctx.organisationId)
    .in("kind", ["regular", "off_cycle"])
    .is("discarded_at", null)
    .in("status", ["draft", "review", "approved"])
    .order("period_start")
    .limit(200);
  if (error) {
    return "Lira couldn't check the pay runs. Make this change on Settings > Leave.";
  }
  const runs = data ?? [];
  return {
    locked: runs
      .filter((r) => r.status === "review" || r.status === "approved")
      .map((r) => ({ start: r.period_start, end: r.period_end, status: r.status })),
    drafts: runs
      .filter((r) => r.status === "draft")
      .map((r) => ({ start: r.period_start, end: r.period_end, offCycle: r.kind === "off_cycle" })),
  };
}

// ---------------------------------------------------------------------------------------------
// What a holiday change touches: days worked and leave on those dates
// ---------------------------------------------------------------------------------------------

export interface DateEffects {
  /** Timesheet days with time worked on the dates, not yet paid (pending, disputed, approved). */
  workedDays: number;
  /** Of those, days already approved. */
  approvedDays: number;
  /** Leave requests of working-day types, waiting or approved, that cover one of the dates. */
  leaveRequests: number;
}

/** Counts only, as the person reads them. Null when a read is refused or fails. */
export async function loadDateEffects(
  ctx: ReadCtx,
  dates: readonly string[],
): Promise<DateEffects | null> {
  if (dates.length === 0) return { workedDays: 0, approvedDays: 0, leaveRequests: 0 };
  const sorted = [...new Set(dates)].sort();
  const [lines, types, requests] = await Promise.all([
    ctx.supabase
      .from("timesheet_lines")
      .select("work_date, status, worked_minutes, ot_minutes")
      .eq("organisation_id", ctx.organisationId)
      .in("work_date", sorted)
      .in("status", ["pending", "disputed", "approved"])
      .limit(5000),
    ctx.supabase
      .from("leave_types")
      .select("id, counting")
      .eq("organisation_id", ctx.organisationId)
      .limit(200),
    ctx.supabase
      .from("leave_requests")
      .select("leave_type_id, start_date, end_date, status")
      .eq("organisation_id", ctx.organisationId)
      .lte("start_date", sorted.at(-1)!)
      .gte("end_date", sorted[0]!)
      .in("status", ["pending_line_manager", "pending_hr", "approved"])
      .limit(5000),
  ]);
  if (lines.error || types.error || requests.error) return null;
  const worked = (lines.data ?? []).filter((l) => l.worked_minutes + l.ot_minutes > 0);
  const workingDayTypes = new Set(
    (types.data ?? []).filter((t) => t.counting === "working_days").map((t) => t.id),
  );
  const leave = (requests.data ?? []).filter(
    (r) =>
      workingDayTypes.has(r.leave_type_id) &&
      sorted.some((d) => r.start_date <= d && d <= r.end_date),
  );
  return {
    workedDays: worked.length,
    approvedDays: worked.filter((l) => l.status === "approved").length,
    leaveRequests: leave.length,
  };
}

// ---------------------------------------------------------------------------------------------
// What a working-week change touches
// ---------------------------------------------------------------------------------------------

export interface WorkWeekEffects {
  /** Active employees with no usual days of their own: the company's week stands in for them. */
  followers: number;
  /** Their timesheet days in the period, worked with no shift, on a weekday the change moves. */
  unrosteredDays: number;
  /** Leave requests (working-day types, waiting or approved) overlapping the period. */
  leaveRequests: number;
}

export async function loadWorkWeekEffects(
  ctx: ReadCtx,
  period: { start: string; end: string },
  movedWeekdays: readonly number[],
): Promise<WorkWeekEffects | null> {
  const [workers, lines, types, requests] = await Promise.all([
    ctx.supabase
      .from("workers")
      .select("id, usual_work_days")
      .eq("organisation_id", ctx.organisationId)
      .eq("status", "active")
      .limit(5000),
    ctx.supabase
      .from("timesheet_lines")
      .select("worker_id, work_date, worked_minutes, ot_minutes, shift_assignment_id, status")
      .eq("organisation_id", ctx.organisationId)
      .gte("work_date", period.start)
      .lte("work_date", period.end)
      .is("shift_assignment_id", null)
      .in("status", ["pending", "disputed", "approved"])
      .limit(5000),
    ctx.supabase
      .from("leave_types")
      .select("id, counting")
      .eq("organisation_id", ctx.organisationId)
      .limit(200),
    ctx.supabase
      .from("leave_requests")
      .select("worker_id, leave_type_id, start_date, end_date")
      .eq("organisation_id", ctx.organisationId)
      .lte("start_date", period.end)
      .gte("end_date", period.start)
      .in("status", ["pending_line_manager", "pending_hr", "approved"])
      .limit(5000),
  ]);
  if (workers.error || lines.error || types.error || requests.error) return null;
  const followers = new Set(
    (workers.data ?? [])
      .filter((w) => !w.usual_work_days || w.usual_work_days.length === 0)
      .map((w) => w.id),
  );
  const moved = new Set(movedWeekdays);
  const weekday = (iso: string) => {
    const d = new Date(`${iso}T00:00:00Z`).getUTCDay();
    return d === 0 ? 7 : d;
  };
  const unrostered = (lines.data ?? []).filter(
    (l) =>
      followers.has(l.worker_id) &&
      l.worked_minutes + l.ot_minutes > 0 &&
      moved.has(weekday(l.work_date)),
  );
  const workingDayTypes = new Set(
    (types.data ?? []).filter((t) => t.counting === "working_days").map((t) => t.id),
  );
  const leave = (requests.data ?? []).filter(
    (r) => followers.has(r.worker_id) && workingDayTypes.has(r.leave_type_id),
  );
  return {
    followers: followers.size,
    unrosteredDays: unrostered.length,
    leaveRequests: leave.length,
  };
}

// ---------------------------------------------------------------------------------------------
// Leave setup
// ---------------------------------------------------------------------------------------------

export interface LeaveSetupState {
  today: string;
  types: LeaveTypeRow[];
}

export async function loadLeaveSetupState(ctx: ReadCtx): Promise<LeaveSetupState> {
  try {
    const setup = await loadLeaveSetup(ctx.supabase, ctx.organisationId);
    return { today: setup.today, types: setup.types };
  } catch (error) {
    failed("the leave types", error);
  }
}

export interface LeaveTypeEffects {
  /** Active employees: each gets a balance of an active type. */
  activeWorkers: number;
  /** Requests of the type still waiting for a decision. */
  waiting: number;
  /** Approved requests of the type that end on or after the date. */
  approvedFrom: number;
}

/** Counts only. Null when a read is refused or fails. */
export async function loadLeaveTypeEffects(
  ctx: ReadCtx,
  leaveTypeId: string | null,
  from: string,
): Promise<LeaveTypeEffects | null> {
  const workers = await ctx.supabase
    .from("workers")
    .select("id", { count: "exact", head: true })
    .eq("organisation_id", ctx.organisationId)
    .eq("status", "active");
  if (workers.error) return null;
  if (!leaveTypeId) return { activeWorkers: workers.count ?? 0, waiting: 0, approvedFrom: 0 };
  const requests = await ctx.supabase
    .from("leave_requests")
    .select("status, end_date")
    .eq("organisation_id", ctx.organisationId)
    .eq("leave_type_id", leaveTypeId)
    .in("status", ["pending_line_manager", "pending_hr", "approved"])
    .limit(5000);
  if (requests.error) return null;
  const rows = requests.data ?? [];
  return {
    activeWorkers: workers.count ?? 0,
    waiting: rows.filter((r) => r.status !== "approved").length,
    approvedFrom: rows.filter((r) => r.status === "approved" && r.end_date >= from).length,
  };
}

// The screen's own dry runs, as the person (each runs the SQL function with p_dry_run).

/** A dry run's refusal in the screen's words (fromLeaveDbError), else "could not read". */
function dryRunFailed(what: string, error: unknown): never {
  if (error instanceof MutationError) throw error;
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  if (code === "42501" || code === "22023" || code === "P0002" || /^ML(LV|HD)\d$/.test(code)) {
    fromLeaveDbError(error as PostgrestError);
  }
  failed(what, error);
}

export async function loadHolidayCopy(
  ctx: ReadCtx,
  fromYear: number,
  toYear: number,
): Promise<HolidayCopyResult> {
  try {
    return await previewCopyHolidays(ctx.supabase, ctx.organisationId, fromYear, toYear);
  } catch (error) {
    dryRunFailed("the holidays to copy", error);
  }
}

export async function loadEntitlementDryRun(
  ctx: ReadCtx,
  data: EntitlementVersionInput,
): Promise<EntitlementChangeResult> {
  try {
    return await previewEntitlementVersion(ctx.supabase, ctx.organisationId, data);
  } catch (error) {
    dryRunFailed("the leave entitlement", error);
  }
}

export async function loadPresetDryRun(
  ctx: ReadCtx,
  preset: "A" | "B",
  from: string | null,
): Promise<PresetResult> {
  try {
    return await previewApplyPreset(ctx.supabase, ctx.organisationId, preset, from);
  } catch (error) {
    dryRunFailed("the leave preset", error);
  }
}

// ---------------------------------------------------------------------------------------------
// Timesheet corrections
// ---------------------------------------------------------------------------------------------

/** The screen's own correction dry run (preview_timesheet_correction), as the person. */
export function loadCorrectionDryRun(
  ctx: ReadCtx,
  data: Parameters<typeof runCorrectionPreview>[2],
): Promise<CorrectionPreview> {
  return runCorrectionPreview(ctx.supabase, ctx.organisationId, data);
}
