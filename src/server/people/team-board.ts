import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { addDays, todayIn } from "@/lib/dates";
import type { OpenedShift } from "@/lib/leave/roster";
import {
  minutesByWorker,
  nextShift,
  summariseMyTeam,
  todayStatus,
  type MyTeamSummary,
  type OpenShift,
  type TeamShift,
  type TodayBoardRow,
  type TodayStatus,
} from "@/lib/my-team";
import {
  liraPerson,
  peopleList,
  SUMMARY_LIST_CAP,
  type NamedList,
  type PersonRef,
} from "@/lib/payroll/checks";
import { isQueryOpen, isQueryOverdue } from "@/lib/queries";
import { mondayOf } from "@/lib/roster";
import { periodFor } from "@/lib/timesheets/minutes";
import { loadAttendanceBoard } from "@/server/workforce/attendance-board";
import {
  loadTimesheetLines,
  loadTimesheetSettings,
  refreshTimesheetRange,
} from "@/server/workforce/timesheets-data";
import type { Database } from "@/types/db";

import { loadBalances, loadLeaveRequests, type LeaveRequestRow } from "./leave-data";
import { loadTeamQueries, type QueryView } from "./queries";
import { loadTeamMembers, type TeamMember } from "./team";

/**
 * My team (slice 4.7, /app/team): everything a line manager's page shows, read with their own
 * client. Reportee details only through public.my_reportees (never public.workers); shifts and
 * open shifts through public.team_shifts and public.team_open_shifts; today from the live board
 * (public.attendance_board); hours from timesheet lines; leave from public.leave_request_list and
 * public.leave_balances; queries through RLS. Slice U.5: any manager role named as someone's line
 * manager has reportees, and roles that read the whole company (owner, admin, hr, ops_manager)
 * get every row from those reads, so each one is narrowed here to the reportees from
 * public.my_reportees. A manager with no reportees sees no one.
 */

type Client = SupabaseClient<Database>;

/** How far ahead "next shift" and the leave cover look, and how far open shifts look. */
export const TEAM_SHIFT_DAYS = 42;
export const OPEN_SHIFT_DAYS = 14;

export interface TeamRow {
  member: TeamMember;
  today: TodayStatus;
  minutesThisWeek: number;
  /** Available annual leave days this year, or null with no annual type or balance. */
  annualLeft: number | null;
  next: TeamShift | null;
}

export interface TeamBoard {
  timeZone: string;
  today: string;
  weekStart: string;
  rows: TeamRow[];
  shifts: TeamShift[];
  openShifts: OpenShift[];
  /** Waiting for the line manager (step 1) or with HR, the caller's reportees only. */
  leave: LeaveRequestRow[];
  /** Per step-1 request: the shifts HR's approval would open (4.5's rule). */
  leaveOpens: Map<string, OpenedShift[]>;
  /** Available days per worker and leave type this year. */
  balances: Map<string, number>;
  queries: QueryView[];
  /** Pending or disputed timesheet days in the current pay period, per reportee. */
  timesheetDaysOpenByWorker: Map<string, number>;
  summary: MyTeamSummary;
  /** The sites the reportees are mapped to (for the subtitle). */
  siteNames: string[];
}

export function balanceKey(workerId: string, leaveTypeId: string): string {
  return `${workerId}:${leaveTypeId}`;
}

function rowsOf<T>(promise: PromiseLike<{ data: T[] | null; error: { code: string } | null }>) {
  return Promise.resolve(promise).then(({ data, error }) => {
    if (error) throw new Error(`Could not read your team (${error.code})`);
    return data ?? [];
  });
}

/** The reportees' assigned shifts from `from` to `to` (public.team_shifts). */
export async function loadTeamShifts(
  supabase: Client,
  organisationId: string,
  from: string,
  to: string,
): Promise<TeamShift[]> {
  const data = await rowsOf(
    supabase.rpc("team_shifts", { p_organisation_id: organisationId, p_from: from, p_to: to }),
  );
  return data.map((r) => ({
    assignmentId: r.assignment_id,
    workerId: r.worker_id,
    shiftDate: r.shift_date,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    siteId: r.site_id,
    siteName: r.site_name,
    postId: r.post_id,
    postName: r.post_name,
    canRemove: r.can_remove,
  }));
}

/** Post-days at the team's sites that still need people (public.team_open_shifts). */
export async function loadOpenShifts(
  supabase: Client,
  organisationId: string,
  from: string,
  to: string,
): Promise<OpenShift[]> {
  const data = await rowsOf(
    supabase.rpc("team_open_shifts", { p_organisation_id: organisationId, p_from: from, p_to: to }),
  );
  return data.map((r) => ({
    postId: r.post_id,
    postName: r.post_name,
    siteId: r.site_id,
    siteName: r.site_name,
    shiftDate: r.shift_date,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    required: r.required_count,
    assigned: r.assigned_count,
  }));
}

/** For each step-1 request the caller decides, the shifts it opens (team_leave_open_shifts). */
export async function loadLeaveOpens(
  supabase: Client,
  organisationId: string,
): Promise<Map<string, OpenedShift[]>> {
  const data = await rowsOf(
    supabase.rpc("team_leave_open_shifts", { p_organisation_id: organisationId }),
  );
  const out = new Map<string, OpenedShift[]>();
  for (const r of data) {
    const list = out.get(r.request_id) ?? [];
    list.push({
      assignmentId: r.assignment_id,
      shiftDate: r.shift_date,
      startsAt: r.starts_at,
      endsAt: r.ends_at,
      siteId: r.site_id,
      siteName: r.site_name,
      postId: r.post_id,
      postName: r.post_name,
    });
    out.set(r.request_id, list);
  }
  return out;
}

/** Logs the error's name only and answers `fallback`. */
async function orEmpty<T>(label: string, promise: Promise<T>, fallback: T): Promise<T> {
  try {
    return await promise;
  } catch (error) {
    console.error(`team.${label}_failed:`, error instanceof Error ? error.name : "unknown");
    return fallback;
  }
}

/** Everything /app/team shows, for the signed-in line manager, at `now`. */
export async function loadTeamBoard(
  supabase: Client,
  organisationId: string,
  now: Date = new Date(),
  {
    refresh = true,
    userId,
  }: {
    refresh?: boolean;
    /** The signed-in user: their own raised queries stay on the Queries tab (as RLS allows). */
    userId?: string;
  } = {},
): Promise<TeamBoard> {
  const settings = await loadTimesheetSettings(supabase, organisationId);
  const timeZone = settings.timeZone;
  const today = todayIn(timeZone, now);
  const weekStart = mondayOf(today);
  const period = periodFor(today, settings.payCycleStartDay);
  const linesFrom = weekStart < period.start ? weekStart : period.start;

  const members = (await loadTeamMembers(supabase, organisationId)).filter(
    (m) => m.status === "active",
  );
  const memberIds = members.map((m) => m.id);
  // Fresh hours for the week and the period, so nobody waits for the 04:00 cron (4.2): the
  // reportees only (an owner's or HR's refresh would otherwise cover the whole company).
  if (refresh && members.length > 0) {
    await orEmpty(
      "refresh",
      refreshTimesheetRange(supabase, organisationId, linesFrom, today, memberIds),
      null,
    );
  }

  const year = Number(today.slice(0, 4));
  const [board, shifts, openShifts, lines, leave, onLeave, balances, annual, queries, leaveOpens] =
    await Promise.all([
      orEmpty("board", loadAttendanceBoard(supabase, organisationId), null),
      orEmpty(
        "shifts",
        loadTeamShifts(supabase, organisationId, today, addDays(today, TEAM_SHIFT_DAYS - 1)),
        [],
      ),
      orEmpty(
        "open_shifts",
        loadOpenShifts(supabase, organisationId, today, addDays(today, OPEN_SHIFT_DAYS - 1)),
        [],
      ),
      orEmpty(
        "lines",
        loadTimesheetLines(supabase, organisationId, linesFrom, today, undefined, memberIds),
        [],
      ),
      orEmpty(
        "leave",
        loadLeaveRequests(supabase, organisationId, {
          statuses: ["pending_line_manager", "pending_hr"],
        }),
        [],
      ),
      orEmpty(
        "on_leave",
        loadLeaveRequests(supabase, organisationId, {
          statuses: ["approved"],
          from: today,
          to: today,
        }),
        [],
      ),
      members.length > 0
        ? orEmpty("balances", loadBalances(supabase, organisationId, year, memberIds), [])
        : Promise.resolve([]),
      orEmpty(
        "annual",
        rowsOf(
          supabase
            .from("leave_types")
            .select("id")
            .eq("organisation_id", organisationId)
            .eq("code", "annual")
            .eq("status", "active")
            .limit(1),
        ).then((r) => r[0]?.id ?? null),
        null,
      ),
      orEmpty(
        "queries",
        loadTeamQueries(supabase, organisationId, 100, { workerIds: memberIds, raisedBy: userId }),
        [],
      ),
      orEmpty("leave_opens", loadLeaveOpens(supabase, organisationId), new Map()),
    ]);

  const ids = new Set(memberIds);
  const boardRows = new Map<string, TodayBoardRow>();
  for (const r of board?.rows ?? []) {
    if (!ids.has(r.workerId)) continue;
    // A worker on two shifts today: the one that needs attention (or is live) wins.
    const seen = boardRows.get(r.workerId);
    if (!seen || seen.status === "clocked_out" || seen.status === "starting") {
      boardRows.set(r.workerId, {
        workerId: r.workerId,
        status: r.status,
        startsAt: r.startsAt,
        lateMinutes: r.lateMinutes,
      });
    }
  }
  // Slice 3.3: someone on a half day still works today.
  const onLeaveIds = new Set(onLeave.filter((r) => !r.half).map((r) => r.workerId));
  const teamLines = lines.filter((l) => ids.has(l.workerId));
  const weekMinutes = minutesByWorker(teamLines.filter((l) => l.workDate >= weekStart));
  const available = new Map<string, number>();
  for (const b of balances) available.set(balanceKey(b.workerId, b.leaveTypeId), b.available);

  const rows: TeamRow[] = members.map((member) => {
    const next = nextShift(shifts, member.id, now) ?? null;
    const laterToday =
      next && next.shiftDate === today && Date.parse(next.startsAt) > now.getTime()
        ? next
        : undefined;
    return {
      member,
      today: todayStatus({
        board: boardRows.get(member.id),
        onLeave: onLeaveIds.has(member.id),
        laterToday,
        now,
        timeZone,
      }),
      minutesThisWeek: weekMinutes.get(member.id) ?? 0,
      annualLeft: annual ? (available.get(balanceKey(member.id, annual)) ?? null) : null,
      next,
    };
  });

  const teamLeave = leave.filter((r) => ids.has(r.workerId));
  // The reportees' queries, and ones the caller raised (a line manager keeps those after the
  // worker moves to another manager, as RLS allows).
  const teamQueries = queries.filter(
    (q) => ids.has(q.workerId) || (userId !== undefined && q.raisedBy === userId),
  );
  const summary = summariseMyTeam({
    today: rows.map((r) => r.today.kind),
    minutesThisWeek: [...weekMinutes.values()].reduce((a, b) => a + b, 0),
    leaveToDecide: teamLeave.filter((r) => r.status === "pending_line_manager" && r.canDecideStep1)
      .length,
    timesheetDaysOpen: teamLines.filter(
      (l) => l.workDate >= period.start && (l.status === "pending" || l.status === "disputed"),
    ).length,
    openQueries: teamQueries.filter((q) => isQueryOpen(q.status)).length,
    overdueQueries: teamQueries.filter((q) => isQueryOverdue(q, today)).length,
    openShifts: openShifts.length,
  });

  return {
    timeZone,
    today,
    weekStart,
    rows,
    shifts,
    openShifts,
    leave: teamLeave,
    leaveOpens,
    balances: available,
    queries: teamQueries,
    timesheetDaysOpenByWorker: countBy(
      teamLines
        .filter(
          (l) => l.workDate >= period.start && (l.status === "pending" || l.status === "disputed"),
        )
        .map((l) => l.workerId),
    ),
    summary,
    siteNames: [...new Set(members.flatMap((m) => m.siteNames))].sort(),
  };
}

function countBy(ids: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const id of ids) out.set(id, (out.get(id) ?? 0) + 1);
  return out;
}

/**
 * Who is behind My team's counts (slice L2.R follow-up, owner 3 Dec 2026): names and staff IDs
 * cleaned with `liraPerson`, at most `SUMMARY_LIST_CAP` a list. No ids, contact details or pay.
 */
export type MyTeamPeople = {
  late: NamedList;
  noShow: NamedList;
  leaveToDecide: NamedList;
  /** Most open days first. */
  timesheetDaysOpen: NamedList<PersonRef & { days: number }>;
};

/** Lira's read (`team.board_summary`): the counts, and the reportees behind them by name. */
export async function loadMyTeamSummary(
  supabase: Client,
  organisationId: string,
): Promise<MyTeamSummary & { people: MyTeamPeople }> {
  // No refresh: an agent read writes nothing (the hours are as of the last refresh or cron).
  const board = await loadTeamBoard(supabase, organisationId, new Date(), { refresh: false });
  const person = (m: TeamMember) =>
    liraPerson({ firstName: m.firstName, lastName: m.lastName, staffId: m.staffId });
  const byKind = (kind: TeamRow["today"]["kind"]) =>
    peopleList(
      board.rows.filter((r) => r.today.kind === kind).map((r) => person(r.member)),
      SUMMARY_LIST_CAP,
    );
  const members = new Map(board.rows.map((r) => [r.member.id, r.member]));
  const openDays = [...board.timesheetDaysOpenByWorker]
    .flatMap(([id, days]) => {
      const m = members.get(id);
      return m ? [{ ...person(m), days }] : [];
    })
    .sort((a, b) => b.days - a.days || a.name.localeCompare(b.name, "en"));
  return {
    ...board.summary,
    people: {
      late: byKind("late"),
      noShow: byKind("no_show"),
      leaveToDecide: peopleList(
        board.leave
          .filter((r) => r.status === "pending_line_manager" && r.canDecideStep1)
          .map((r) => liraPerson({ firstName: r.workerName, lastName: "", staffId: r.staffId })),
        SUMMARY_LIST_CAP,
      ),
      timesheetDaysOpen: peopleList(openDays, SUMMARY_LIST_CAP, true),
    },
  };
}
