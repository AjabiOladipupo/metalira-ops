import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { LAGOS_TIME_ZONE, todayIn } from "@/lib/dates";
import {
  liraPerson,
  NOT_VISIBLE,
  SUMMARY_LIST_CAP,
  type NamedList,
  type PersonRef,
} from "@/lib/payroll/checks";
import { periodFor, type TimesheetException } from "@/lib/timesheets/minutes";
import type { Database } from "@/types/db";

/**
 * Timesheet reads (slice 4.2). Every query runs with the signed-in user's own client and is
 * scoped to the active organisation, so RLS decides who sees what: owner, admin, hr and
 * ops_manager every line; a line manager their reportees'; a worker their own. Lines carry ids,
 * dates and minutes only: no names, no locations, no money.
 *
 * `refreshTimesheetRange` is the hook slice 4.3's timesheet screen calls before it reads, so
 * nobody waits for the 04:00 cron ("opening the timesheet screen refreshes the range it shows").
 */

type Client = SupabaseClient<Database>;

const PAGE = 1000;

export const timesheetRangeInput = z
  .object({
    from: z.iso.date("Choose the first day"),
    to: z.iso.date("Choose the last day"),
  })
  .refine((v) => v.from <= v.to, "The last day comes after the first");

export const timesheetSummaryInput = z.object({
  /** A day in the period wanted; today when left out. */
  date: z.iso.date("Choose a day").optional(),
});

export interface RefreshResult {
  inserted: number;
  updated: number;
  deleted: number;
}

/**
 * Rebuilds the pending and disputed lines from `from` to `to` (62 days at most) for the workers
 * the caller may see (the database narrows a line manager to their reportees and a worker to
 * themselves). Decided lines are never touched.
 */
export async function refreshTimesheetRange(
  supabase: Client,
  organisationId: string,
  from: string,
  to: string,
  workerIds?: string[],
): Promise<RefreshResult> {
  const { data, error } = await supabase.rpc("refresh_timesheet_lines", {
    p_organisation_id: organisationId,
    p_from: from,
    p_to: to,
    ...(workerIds ? { p_worker_ids: workerIds } : {}),
  });
  if (error) throw new Error(`Could not refresh timesheets (${error.code})`);
  const r = (data ?? {}) as Record<string, unknown>;
  return {
    inserted: Number(r.inserted ?? 0),
    updated: Number(r.updated ?? 0),
    deleted: Number(r.deleted ?? 0),
  };
}

export interface TimesheetSettings {
  timeZone: string;
  payCycleStartDay: number;
}

export async function loadTimesheetSettings(
  supabase: Client,
  organisationId: string,
): Promise<TimesheetSettings> {
  const { data, error } = await supabase
    .from("organisations")
    .select("timezone, pay_cycle_start_day")
    .eq("id", organisationId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the company: ${error.message}`);
  return {
    timeZone: data?.timezone ?? LAGOS_TIME_ZONE,
    payCycleStartDay: data?.pay_cycle_start_day ?? 20,
  };
}

export interface TimesheetLine {
  id: string;
  timesheetId: string;
  workerId: string;
  workDate: string;
  shiftAssignmentId: string | null;
  shiftId: string | null;
  postId: string | null;
  siteId: string | null;
  inPunchId: string | null;
  outPunchId: string | null;
  scheduledMinutes: number;
  workedMinutes: number;
  lateMinutes: number;
  earlyMinutes: number;
  otMinutes: number;
  exceptions: TimesheetException[];
  needsReview: boolean;
  status: "pending" | "approved" | "rejected" | "disputed";
}

const LINE_COLUMNS =
  "id, timesheet_id, worker_id, work_date, shift_assignment_id, shift_id, post_id, site_id, in_punch_id, out_punch_id, scheduled_minutes, worked_minutes, late_minutes, early_minutes, ot_minutes, exceptions, needs_review, status";

/** The lines from `from` to `to` the caller may read, by day then worker. */
export async function loadTimesheetLines(
  supabase: Client,
  organisationId: string,
  from: string,
  to: string,
  cap = 20_000,
  /** Only these workers' days (My team's reportees); every day the caller may read when absent. */
  workerIds?: readonly string[],
): Promise<TimesheetLine[]> {
  const out: TimesheetLine[] = [];
  if (workerIds && workerIds.length === 0) return out;
  for (let start = 0; start < cap; start += PAGE) {
    let query = supabase
      .from("timesheet_lines")
      .select(LINE_COLUMNS)
      .eq("organisation_id", organisationId)
      .gte("work_date", from)
      .lte("work_date", to);
    if (workerIds) query = query.in("worker_id", [...workerIds]);
    const { data, error } = await query
      .order("work_date")
      .order("worker_id")
      .order("id")
      .range(start, start + PAGE - 1);
    if (error) throw new Error(`Could not read timesheet days: ${error.message}`);
    for (const row of data ?? []) {
      out.push({
        id: row.id,
        timesheetId: row.timesheet_id,
        workerId: row.worker_id,
        workDate: row.work_date,
        shiftAssignmentId: row.shift_assignment_id,
        shiftId: row.shift_id,
        postId: row.post_id,
        siteId: row.site_id,
        inPunchId: row.in_punch_id,
        outPunchId: row.out_punch_id,
        scheduledMinutes: row.scheduled_minutes,
        workedMinutes: row.worked_minutes,
        lateMinutes: row.late_minutes,
        earlyMinutes: row.early_minutes,
        otMinutes: row.ot_minutes,
        exceptions: row.exceptions as TimesheetException[],
        needsReview: row.needs_review,
        status: row.status as TimesheetLine["status"],
      });
    }
    if ((data ?? []).length < PAGE) break;
  }
  return out;
}

export interface TimesheetSummary {
  periodStart: string;
  periodEnd: string;
  days: number;
  workers: number;
  pending: number;
  approved: number;
  rejected: number;
  disputed: number;
  /** Pending or disputed days with at least one exception. */
  flagged: number;
  /** Pending or disputed days whose punch time rests on the phone (decision 12). */
  needsReview: number;
  /** Pending days with no exception and nothing to review. */
  clean: number;
  noClockOut: number;
  noShow: number;
  late: number;
  workedMinutes: number;
  otMinutes: number;
}

/** Counts only (Lira's compact read): no names, ids or personal data. */
export function summariseLines(
  lines: readonly TimesheetLine[],
  period: { start: string; end: string },
): TimesheetSummary {
  const open = (l: TimesheetLine) => l.status === "pending" || l.status === "disputed";
  const has = (l: TimesheetLine, e: TimesheetException) => l.exceptions.includes(e);
  return {
    periodStart: period.start,
    periodEnd: period.end,
    days: lines.length,
    workers: new Set(lines.map((l) => l.workerId)).size,
    pending: lines.filter((l) => l.status === "pending").length,
    approved: lines.filter((l) => l.status === "approved").length,
    rejected: lines.filter((l) => l.status === "rejected").length,
    disputed: lines.filter((l) => l.status === "disputed").length,
    flagged: lines.filter((l) => open(l) && l.exceptions.length > 0).length,
    needsReview: lines.filter((l) => open(l) && l.needsReview).length,
    clean: lines.filter(
      (l) => l.status === "pending" && l.exceptions.length === 0 && !l.needsReview,
    ).length,
    noClockOut: lines.filter((l) => open(l) && has(l, "no_clock_out")).length,
    noShow: lines.filter((l) => open(l) && has(l, "no_show")).length,
    late: lines.filter((l) => has(l, "late")).length,
    workedMinutes: lines.reduce((sum, l) => sum + l.workedMinutes, 0),
    otMinutes: lines.reduce((sum, l) => sum + l.otMinutes, 0),
  };
}

/** A worker with their open (pending or disputed) days in the period. */
export type OpenDaysPerson = PersonRef & { pending: number; disputed: number };

/**
 * The pay period holding `date` (today when left out), its counts, and the workers with the most
 * open days by name (slice L2.R follow-up, owner 3 Dec 2026): at most `SUMMARY_LIST_CAP`, names
 * read under the caller's own RLS and cleaned with `liraPerson`. Reads, never refreshes.
 */
export async function loadTimesheetSummary(
  supabase: Client,
  organisationId: string,
  date?: string,
): Promise<TimesheetSummary & { people?: { openDays: NamedList<OpenDaysPerson> } }> {
  const settings = await loadTimesheetSettings(supabase, organisationId);
  const period = periodFor(date ?? todayIn(settings.timeZone), settings.payCycleStartDay);
  const lines = await loadTimesheetLines(supabase, organisationId, period.start, period.end);
  const open = new Map<string, { pending: number; disputed: number }>();
  for (const l of lines) {
    if (l.status !== "pending" && l.status !== "disputed") continue;
    const row = open.get(l.workerId) ?? { pending: 0, disputed: 0 };
    row[l.status] += 1;
    open.set(l.workerId, row);
  }
  // Disputed first, then the most open days; the id only breaks ties, before names are read.
  const ranked = [...open].sort(
    ([a, x], [b, y]) =>
      y.disputed - x.disputed ||
      y.pending + y.disputed - (x.pending + x.disputed) ||
      a.localeCompare(b),
  );
  const top = ranked.slice(0, SUMMARY_LIST_CAP);
  const names = await workerNames(
    supabase,
    organisationId,
    top.map(([id]) => id),
  );
  const summary = summariseLines(lines, period);
  // The counts stand on their own: when the names can't be read, they come without names.
  if (names === null) return summary;
  return {
    ...summary,
    people: {
      openDays: {
        people: top.map(([id, days]) => ({ ...(names.get(id) ?? NOT_VISIBLE), ...days })),
        more: ranked.length - top.length,
      },
    },
  };
}

/** Names and staff IDs for `ids`, as the caller's RLS returns them; null when the read fails. */
async function workerNames(
  supabase: Client,
  organisationId: string,
  ids: readonly string[],
): Promise<Map<string, PersonRef> | null> {
  const out = new Map<string, PersonRef>();
  if (ids.length === 0) return out;
  const { data, error } = await supabase
    .from("workers")
    .select("id, first_name, last_name, staff_id")
    .eq("organisation_id", organisationId)
    .in("id", [...ids]);
  if (error) return null;
  for (const w of data ?? []) {
    out.set(
      w.id,
      liraPerson({ firstName: w.first_name, lastName: w.last_name, staffId: w.staff_id }),
    );
  }
  return out;
}
