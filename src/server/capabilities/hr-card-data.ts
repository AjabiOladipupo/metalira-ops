import "server-only";

import type { WorkerChangeRequestStatus, WorkerChangeTopic } from "@/lib/worker-requests";
import { MutationError, type MutationContext } from "@/server/identity/mutate";
import { loadBalances, type BalanceRow } from "@/server/people/leave-data";
import {
  loadOfficeSiteIds,
  toReviewDay,
  type ReviewDay,
} from "@/server/workforce/timesheet-review-data";
import { addDays, todayIn } from "@/lib/dates";
import { periodFor } from "@/lib/timesheets/minutes";
import { loadTimesheetSettings, refreshTimesheetRange } from "@/server/workforce/timesheets-data";

/**
 * What the role-parity HR cards read (docs/LIRA.md "What role parity HR built"), each with the
 * person's own client, under their own row-level security, never the secret key. The previews
 * (./hr-card-previews.ts) and the cards' pins (src/server/lira/hr-cards.ts) read through these
 * functions only, so a unit test can stand in for the database in one place.
 *
 * None of them selects a phone, email, NIN, BVN, bank account, RSA PIN, selfie or location.
 */

type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

function failed(what: string, cause: unknown): never {
  throw new MutationError("failed", `Could not read ${what}.`, {}, { cause });
}

// ---------------------------------------------------------------------------------------------
// Timesheet days
// ---------------------------------------------------------------------------------------------

/** One worker's timesheet days on one date, as the Timesheets screen shows them to the person. */
export async function loadWorkerDays(
  ctx: ReadCtx,
  workerId: string,
  date: string,
  options: { refresh?: boolean } = {},
): Promise<ReviewDay[]> {
  if (options.refresh) {
    try {
      // As opening Timesheets does: the day is rebuilt from its punches before it is read.
      await refreshTimesheetRange(ctx.supabase, ctx.organisationId, date, date);
    } catch {
      throw new MutationError(
        "invalid",
        "The timesheet days couldn't be brought up to date just now. Try again in a minute.",
      );
    }
  }
  const [review, offices] = await Promise.all([
    ctx.supabase.rpc("timesheet_review_days", {
      p_organisation_id: ctx.organisationId,
      p_from: date,
      p_to: date,
    }),
    loadOfficeSiteIds(ctx.supabase, ctx.organisationId),
  ]);
  if (review.error) {
    if (review.error.code === "42501") {
      throw new MutationError("forbidden", "Your role can't see that employee's timesheets.");
    }
    failed("the timesheet days", review.error);
  }
  return (review.data ?? [])
    .filter((r) => r.worker_id === workerId)
    .map((r) => toReviewDay(r, offices));
}

/** One timesheet day by its id, as the Timesheets screen shows it to the person, or null. */
export async function loadDecisionDay(ctx: ReadCtx, lineId: string): Promise<ReviewDay | null> {
  const { data: line, error } = await ctx.supabase
    .from("timesheet_lines")
    .select("id, worker_id, work_date")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", lineId)
    .maybeSingle();
  if (error) failed("the timesheet day", error);
  if (!line) return null;
  const days = await loadWorkerDays(ctx, line.worker_id, line.work_date);
  return days.find((d) => d.id === lineId) ?? null;
}

/** The person's own worker records (a manager who is also an employee). */
export async function loadOwnWorkerIds(ctx: ReadCtx & { userId: string }): Promise<Set<string>> {
  const { data, error } = await ctx.supabase
    .from("memberships")
    .select("worker_id")
    .eq("organisation_id", ctx.organisationId)
    .eq("user_id", ctx.userId);
  if (error) failed("your membership", error);
  return new Set((data ?? []).flatMap((m) => (m.worker_id ? [m.worker_id] : [])));
}

// ---------------------------------------------------------------------------------------------
// Employees and departments
// ---------------------------------------------------------------------------------------------

/** An employee's ordinary details: never contact details or personal numbers. */
export interface WorkerBasics {
  id: string;
  staffId: string;
  firstName: string;
  lastName: string;
  jobTitle: string | null;
  employmentType: string;
  startDate: string;
  status: string;
}

export async function loadWorkerBasics(
  ctx: ReadCtx,
  workerId: string,
): Promise<WorkerBasics | null> {
  const { data, error } = await ctx.supabase
    .from("workers")
    .select("id, staff_id, first_name, last_name, job_title, employment_type, start_date, status")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", workerId)
    .maybeSingle();
  if (error) failed("the employee", error);
  if (!data) return null;
  return {
    id: data.id,
    staffId: data.staff_id,
    firstName: data.first_name,
    lastName: data.last_name,
    jobTitle: data.job_title,
    employmentType: data.employment_type,
    startDate: data.start_date,
    status: data.status,
  };
}

export interface DepartmentRow {
  id: string;
  name: string;
  headWorkerId: string | null;
  /** The department it sits under (slice 12.6). */
  parentId: string | null;
}

export async function loadDepartment(ctx: ReadCtx, id: string): Promise<DepartmentRow | null> {
  const { data, error } = await ctx.supabase
    .from("departments")
    .select("id, name, head_worker_id, parent_id")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", id)
    .maybeSingle();
  if (error) failed("the department", error);
  return data
    ? {
        id: data.id,
        name: data.name,
        headWorkerId: data.head_worker_id,
        parentId: data.parent_id,
      }
    : null;
}

// ---------------------------------------------------------------------------------------------
// Change requests (worker app "Ask HR to change something")
// ---------------------------------------------------------------------------------------------

export interface ChangeRequestRow {
  id: string;
  workerId: string;
  workerName: string;
  staffId: string;
  topic: WorkerChangeTopic;
  /** The worker's own words. Shown to the person on a card; never sent to the model. */
  details: string;
  status: WorkerChangeRequestStatus;
  createdAt: string;
}

const CHANGE_LIMIT = 500;

async function changeRequests(
  ctx: ReadCtx,
  filter: { id?: string; status?: WorkerChangeRequestStatus },
): Promise<ChangeRequestRow[]> {
  let query = ctx.supabase
    .from("worker_change_requests")
    .select("id, worker_id, topic, details, status, created_at")
    .eq("organisation_id", ctx.organisationId);
  if (filter.id) query = query.eq("id", filter.id);
  if (filter.status) query = query.eq("status", filter.status);
  const { data, error } = await query.order("created_at", { ascending: true }).limit(CHANGE_LIMIT);
  if (error) {
    if (error.code === "42501") {
      throw new MutationError("forbidden", "Your role can't see change requests.");
    }
    failed("the change requests", error);
  }
  const rows = data ?? [];
  const workerIds = [...new Set(rows.map((r) => r.worker_id))];
  const names = new Map<string, { name: string; staffId: string }>();
  if (workerIds.length > 0) {
    const { data: workers, error: workerError } = await ctx.supabase
      .from("workers")
      .select("id, first_name, last_name, staff_id")
      .eq("organisation_id", ctx.organisationId)
      .in("id", workerIds);
    if (workerError) failed("the employees", workerError);
    for (const w of workers ?? []) {
      names.set(w.id, { name: `${w.first_name} ${w.last_name}`.trim(), staffId: w.staff_id });
    }
  }
  return rows.map((r) => ({
    id: r.id,
    workerId: r.worker_id,
    workerName: names.get(r.worker_id)?.name ?? "Unnamed",
    staffId: names.get(r.worker_id)?.staffId ?? "",
    topic: r.topic,
    details: r.details,
    status: r.status,
    createdAt: r.created_at,
  }));
}

/** Open change requests, oldest first (at most 500). */
export function loadOpenChangeRequests(ctx: ReadCtx): Promise<ChangeRequestRow[]> {
  return changeRequests(ctx, { status: "open" });
}

export async function loadChangeRequest(
  ctx: ReadCtx,
  id: string,
): Promise<ChangeRequestRow | null> {
  return (await changeRequests(ctx, { id }))[0] ?? null;
}

// ---------------------------------------------------------------------------------------------
// Leave types and balances
// ---------------------------------------------------------------------------------------------

export interface LeaveTypeRow {
  id: string;
  name: string;
  active: boolean;
  /** Whether the type is paid leave at all (money review L1); the percent is on the request. */
  paid: boolean;
}

/** The company's leave types (names and whether paid). */
export async function loadLeaveTypes(ctx: ReadCtx): Promise<LeaveTypeRow[]> {
  const { data, error } = await ctx.supabase
    .from("leave_types")
    .select("id, name, status, paid")
    .eq("organisation_id", ctx.organisationId)
    .limit(200);
  if (error) failed("the leave types", error);
  return (data ?? []).map((t) => ({
    id: t.id,
    name: t.name,
    active: t.status === "active",
    paid: t.paid,
  }));
}

// ---------------------------------------------------------------------------------------------
// Pay periods and runs (money review of PR #147)
// ---------------------------------------------------------------------------------------------

/** The longest range `lira_timesheet_posted_days` takes (62 days after the first). */
const POSTED_RANGE_DAYS = 62;

/**
 * The dates from `from` to `to` that are in a paid pay period (an approved or released regular
 * run: `public.lira_timesheet_posted_days`, migration 20261204140000). Dates only, no run or
 * amount. A longer range is cut to its first 63 days. Null when the person's role can't ask or
 * the read failed: a caller treats that as "can't tell" and refuses or says so.
 */
export async function loadPostedDays(
  ctx: ReadCtx,
  from: string,
  to: string,
): Promise<Set<string> | null> {
  const last = addDays(from, POSTED_RANGE_DAYS);
  const { data, error } = await ctx.supabase.rpc("lira_timesheet_posted_days", {
    p_organisation_id: ctx.organisationId,
    p_from: from,
    p_to: to < last ? to : last,
  });
  if (error) return null;
  return new Set((data ?? []).map((d) => String(d)));
}

/** The pay period holding today, by the company's pay cycle (as the Timesheets screen). */
export async function loadCurrentPayPeriod(ctx: ReadCtx): Promise<{ start: string; end: string }> {
  const settings = await loadTimesheetSettings(ctx.supabase, ctx.organisationId);
  return periodFor(todayIn(settings.timeZone), settings.payCycleStartDay);
}

/**
 * Whether the worker has a payslip in a run that is in review or approved (submitted, not yet
 * released or returned). Null when the person can't read payroll or the read failed.
 */
export async function loadWorkerInRunUnderReview(
  ctx: ReadCtx,
  workerId: string,
): Promise<boolean | null> {
  const runs = await ctx.supabase
    .from("payroll_runs")
    .select("id")
    .eq("organisation_id", ctx.organisationId)
    .in("status", ["review", "approved"])
    .limit(50);
  if (runs.error) return null;
  const ids = (runs.data ?? []).map((r) => r.id);
  if (ids.length === 0) return false;
  const slips = await ctx.supabase
    .from("payslips")
    .select("id")
    .eq("organisation_id", ctx.organisationId)
    .eq("worker_id", workerId)
    .in("run_id", ids)
    .limit(1);
  if (slips.error) return null;
  return (slips.data ?? []).length > 0;
}

/** One worker's balance of one leave type in one year, as the Leave screen shows it. */
export async function loadLeaveBalance(
  ctx: ReadCtx,
  workerId: string,
  leaveTypeId: string,
  year: number,
): Promise<BalanceRow | null> {
  const rows = await loadBalances(ctx.supabase, ctx.organisationId, year, [workerId]);
  return rows.find((r) => r.leaveTypeId === leaveTypeId) ?? null;
}

/**
 * Change requests Lira may close: a name, work details, or something else without a personal
 * number in it. Phone, email, next of kin, NIN and tax or pension requests touch contact details
 * or personal numbers, so they stay on the worker's page (Claude default under the owner's
 * delegation, 3 Dec 2026).
 */
export const LIRA_CHANGE_TOPICS: ReadonlySet<string> = new Set(["name", "work", "other"]);

/** Whether a request's text holds a run of 10 or more digits (a personal number). */
export function hasLongNumber(text: string): boolean {
  return /[0-9]{10,}/.test(text.replace(/[^A-Za-z0-9]/g, ""));
}

/**
 * Open change requests as the model gets them (the `people.change_requests` read): who, what
 * about, when, and whether Lira may close it. Never the worker's own words, which can hold a
 * phone number or an address.
 */
export function changeRequestsForModel(rows: readonly ChangeRequestRow[]) {
  const LIMIT = 30;
  const shown = rows.slice(0, LIMIT).map((r) => ({
    worker: r.workerName,
    staffId: r.staffId,
    topic: r.topic,
    sent: r.createdAt.slice(0, 10),
    liraMayClose: LIRA_CHANGE_TOPICS.has(r.topic) && !hasLongNumber(r.details),
  }));
  return { open: rows.length, requests: shown, more: Math.max(0, rows.length - LIMIT) };
}
