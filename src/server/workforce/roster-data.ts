import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { addDays } from "@/lib/dates";
import type { LeaveSpan } from "@/lib/leave/roster";
import {
  buildRosterWeek,
  mondayOf,
  weekEnd,
  type RequiredShift,
  type RosterAssignment,
  type RosterWeek,
} from "@/lib/roster";
import {
  topSuggestion,
  type BookedShift,
  type CandidateWorker,
  type Suggestion,
} from "@/lib/roster-suggestions";
import { loadRequiredShifts } from "@/server/business/activation-data";
import { loadAttendanceOff } from "@/server/people/attendance";
import { loadTeamMembers } from "@/server/people/team";
import type { Say } from "@/lib/words";
import type { Database } from "@/types/db";

import { fromRosterDbError, toCopyWeekResult, type CopyWeekResult } from "./roster";

/**
 * Roster reads (slice 3.2). Every query runs with the signed-in user's own client and is scoped
 * to the active organisation, so RLS decides who sees what: shifts and assignments for owner,
 * admin and ops_manager (line managers and workers see only their part). Personal data stays out:
 * names and staff IDs only.
 */

type Client = SupabaseClient<Database>;

const UUID = /^[0-9a-f-]{36}$/i;
const PAGE = 1000;

/** Reads every page of a query (PostgREST returns at most 1000 rows at a time). */
async function allPages<T>(
  page: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  what: string,
  cap = 10_000,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < cap; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(`Could not read ${what}: ${error.message}`);
    out.push(...(data ?? []));
    if ((data ?? []).length < PAGE) break;
  }
  return out;
}

export interface RosterSettings {
  timeZone: string;
  /** standard_shift_minutes × work_days_per_week. */
  weeklyStandardMinutes: number;
}

export async function loadRosterSettings(
  supabase: Client,
  organisationId: string,
): Promise<RosterSettings> {
  const { data, error } = await supabase
    .from("organisations")
    .select("timezone, standard_shift_minutes, work_days_per_week")
    .eq("id", organisationId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the company: ${error.message}`);
  return {
    timeZone: data?.timezone ?? "Africa/Lagos",
    weeklyStandardMinutes: (data?.standard_shift_minutes ?? 480) * (data?.work_days_per_week ?? 5),
  };
}

/** How the signed-in person manages a site's roster (private.roster_site_scope, slice HO.2). */
export type RosterScope = "all" | "office" | "team";

export interface RosterSite {
  id: string;
  name: string;
  clientName: string;
  archived: boolean;
  /** "office" for the company's own offices (slice HO.2): never billed. */
  kind: "office" | "client";
  /**
   * "all" for owner, admin and ops_manager; "office" for HR at an office; "team" for a line
   * manager at their team's office (their reportees only, never themselves).
   */
  scope: RosterScope;
}

/**
 * The sites the signed-in person rosters (public.roster_manageable_sites, slice HO.2): clients'
 * sites with a post open now or closed in the last 60 days (so last weeks stay reachable), for
 * owner, admin and ops_manager; and offices for them, HR, and a line manager at their team's
 * offices. Offices first, then by client and site name. The database counts the 60 days from
 * the company's today.
 */
export async function loadRosterSites(
  supabase: Client,
  organisationId: string,
): Promise<RosterSite[]> {
  const { data, error } = await supabase.rpc("roster_manageable_sites", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read sites: ${error.message}`);
  return (data ?? []).map((s) => ({
    id: s.site_id,
    name: s.site_name,
    clientName: s.client_name ?? "",
    archived: s.archived,
    kind: s.kind === "office" ? "office" : "client",
    scope: s.scope === "all" || s.scope === "office" ? s.scope : "team",
  }));
}

interface AssignmentRow {
  id: string;
  shift_id: string;
  worker_id: string;
  site_id: string;
  shift_date: string;
  starts_at: string;
  ends_at: string;
}

async function loadAssignments(
  supabase: Client,
  organisationId: string,
  from: string,
  to: string,
  siteId?: string,
): Promise<AssignmentRow[]> {
  return allPages((start, end) => {
    let query = supabase
      .from("shift_assignments")
      .select("id, shift_id, worker_id, site_id, shift_date, starts_at, ends_at")
      .eq("organisation_id", organisationId)
      .eq("status", "assigned")
      .gte("shift_date", from)
      .lte("shift_date", to);
    if (siteId) query = query.eq("site_id", siteId);
    return query.order("id").range(start, end);
  }, "assignments");
}

/**
 * Who is on each post on one day at the given sites (`postId` -> worker ids), as the roster grid
 * reads it (Lira decision 28: "Fill tomorrow's gaps"). Read with the person's own client.
 */
export async function loadAssignedOn(
  supabase: Client,
  organisationId: string,
  date: string,
  siteIds: readonly string[],
): Promise<Map<string, string[]>> {
  const sites = new Set(siteIds);
  const rows = (await loadAssignments(supabase, organisationId, date, date)).filter((r) =>
    sites.has(r.site_id),
  );
  const posts = await loadShiftPosts(supabase, organisationId, [
    ...new Set(rows.map((r) => r.shift_id)),
  ]);
  const out = new Map<string, string[]>();
  for (const r of rows) {
    const postId = posts.get(r.shift_id);
    if (!postId) continue;
    const list = out.get(postId) ?? [];
    if (!list.includes(r.worker_id)) list.push(r.worker_id);
    out.set(postId, list);
  }
  return out;
}

/** shift id -> post id, for the shifts the assignments point at. */
async function loadShiftPosts(
  supabase: Client,
  organisationId: string,
  shiftIds: readonly string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < shiftIds.length; i += 300) {
    const chunk = shiftIds.slice(i, i + 300);
    const { data, error } = await supabase
      .from("shifts")
      .select("id, post_id")
      .eq("organisation_id", organisationId)
      .in("id", chunk);
    if (error) throw new Error(`Could not read shifts: ${error.message}`);
    for (const row of data ?? []) out.set(row.id, row.post_id);
  }
  return out;
}

async function loadPostNames(
  supabase: Client,
  organisationId: string,
  postIds: readonly string[],
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (let i = 0; i < postIds.length; i += 300) {
    const { data, error } = await supabase
      .from("posts")
      .select("id, name")
      .eq("organisation_id", organisationId)
      .in("id", postIds.slice(i, i + 300));
    if (error) throw new Error(`Could not read posts: ${error.message}`);
    for (const row of data ?? []) out[row.id] = row.name;
  }
  return out;
}

/** A worker approved leave took off a post-day (slice 4.5), for the grid's "On leave" chip. */
export interface OnLeaveChip {
  assignmentId: string;
  workerId: string;
  workerName: string;
  staffId: string;
}

export interface RosterWeekData {
  week: RosterWeek;
  required: RequiredShift[];
  /** `${postId}|${date}` -> the workers approved leave took off that post-day. */
  onLeave: Record<string, OnLeaveChip[]>;
}

/**
 * The assignments at a site that approved leave opened, while the leave stands
 * (public.roster_leave_removals: owner, admin, ops_manager). Other roles get none.
 */
async function loadLeaveRemovals(
  supabase: Client,
  organisationId: string,
  siteId: string,
  from: string,
  to: string,
): Promise<{ assignmentId: string; postId: string; date: string; workerId: string }[]> {
  const { data, error } = await supabase.rpc("roster_leave_removals", {
    p_organisation_id: organisationId,
    p_site_id: siteId,
    p_from: from,
    p_to: to,
  });
  if (error) {
    if (error.code === "42501") return [];
    throw new Error(`Could not read leave on the roster: ${error.message}`);
  }
  return (data ?? []).map((r) => ({
    assignmentId: r.assignment_id,
    postId: r.post_id,
    date: r.shift_date,
    workerId: r.worker_id,
  }));
}

/**
 * Approved and pending leave overlapping two days (public.roster_leave: owner, admin,
 * ops_manager, or the site's roster scope when a site is given; worker ids and dates only). Other roles get none: their suggestions don't skip
 * leave, and the database refuses an assignment onto approved leave anyway.
 */
export async function loadRosterLeave(
  supabase: Client,
  organisationId: string,
  from: string,
  to: string,
  siteId?: string,
): Promise<LeaveSpan[]> {
  // With a site (slice HO.2), HR at an office and a line manager at their team's office read the
  // leave of the people they may roster there; without one, owner, admin and ops_manager only.
  const { data, error } = await supabase.rpc("roster_leave", {
    p_organisation_id: organisationId,
    p_from: from,
    p_to: to,
    ...(siteId ? { p_site_id: siteId } : {}),
  });
  if (error) {
    if (error.code === "42501") return [];
    throw new Error(`Could not read leave: ${error.message}`);
  }
  return (data ?? []).map((r) => ({
    workerId: r.worker_id,
    startDate: r.start_date,
    endDate: r.end_date,
    status: r.status === "approved" ? "approved" : "pending",
    half: r.half,
  }));
}

/** The grid for one site and week: `required_shifts` plus who is assigned. */
export async function loadRosterWeek(
  supabase: Client,
  organisationId: string,
  siteId: string,
  weekStart: string,
  timeZone: string,
): Promise<RosterWeekData> {
  const start = mondayOf(weekStart);
  const end = weekEnd(start);
  if (!UUID.test(siteId)) {
    return {
      week: buildRosterWeek({ weekStart: start, required: [], assignments: [], timeZone }),
      required: [],
      onLeave: {},
    };
  }
  const [requiredAll, rows, removals] = await Promise.all([
    loadRequiredShifts(supabase, organisationId, start, end),
    loadAssignments(supabase, organisationId, start, end, siteId),
    loadLeaveRemovals(supabase, organisationId, siteId, start, end),
  ]);
  const required: RequiredShift[] = requiredAll
    .filter((r) => r.siteId === siteId)
    .map((r) => ({
      postId: r.postId,
      postName: r.postName,
      siteId: r.siteId,
      date: r.date,
      startsAt: r.startsAt,
      endsAt: r.endsAt,
      requiredCount: r.requiredCount,
    }));

  const shiftPosts = await loadShiftPosts(supabase, organisationId, [
    ...new Set(rows.map((r) => r.shift_id)),
  ]);
  const workerIds = [...new Set(rows.map((r) => r.worker_id))];
  const nameIds = [...new Set([...workerIds, ...removals.map((r) => r.workerId)])];
  const [workers, mappings] = await Promise.all([
    nameIds.length
      ? supabase
          .from("workers")
          .select("id, staff_id, first_name, last_name")
          .eq("organisation_id", organisationId)
          .in("id", nameIds)
      : Promise.resolve({ data: [], error: null }),
    workerIds.length
      ? supabase
          .from("worker_assignments")
          .select("worker_id, effective_from, effective_to")
          .eq("organisation_id", organisationId)
          .eq("site_id", siteId)
          .in("worker_id", workerIds)
          .lte("effective_from", end)
          .or(`effective_to.is.null,effective_to.gte.${start}`)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (workers.error) throw new Error(`Could not read employees: ${workers.error.message}`);
  if (mappings.error) throw new Error(`Could not read mappings: ${mappings.error.message}`);
  const workerById = new Map<
    string,
    { id: string; staff_id: string; first_name: string; last_name: string }
  >((workers.data ?? []).map((w) => [w.id, w] as const));
  // Slice HO.2: a line manager doesn't read public.workers (slice 4.0); the people on their
  // team's shifts are their reportees, named through public.my_reportees.
  if (nameIds.some((id) => !workerById.has(id))) {
    for (const m of await loadTeamMembers(supabase, organisationId)) {
      if (!workerById.has(m.id)) {
        workerById.set(m.id, {
          id: m.id,
          staff_id: m.staffId,
          first_name: m.firstName,
          last_name: m.lastName,
        });
      }
    }
  }

  const requiredPosts = new Set(required.map((r) => r.postId));
  const missingPosts = [...new Set(shiftPosts.values())].filter((id) => !requiredPosts.has(id));
  const postNames = missingPosts.length
    ? await loadPostNames(supabase, organisationId, missingPosts)
    : {};

  const assignments: RosterAssignment[] = rows.map((r) => {
    const w = workerById.get(r.worker_id);
    const mapped = (mappings.data ?? []).some(
      (m) =>
        m.worker_id === r.worker_id &&
        m.effective_from <= r.shift_date &&
        (m.effective_to === null || m.effective_to >= r.shift_date),
    );
    return {
      id: r.id,
      shiftId: r.shift_id,
      postId: shiftPosts.get(r.shift_id) ?? "",
      date: r.shift_date,
      workerId: r.worker_id,
      workerName: w ? `${w.first_name} ${w.last_name}` : "Employee",
      staffId: w?.staff_id ?? "",
      startsAt: r.starts_at,
      endsAt: r.ends_at,
      mapped,
    };
  });

  const onLeave: Record<string, OnLeaveChip[]> = {};
  for (const r of removals) {
    const key = `${r.postId}|${r.date}`;
    const w = workerById.get(r.workerId);
    const list = onLeave[key] ?? [];
    if (list.some((c) => c.workerId === r.workerId)) continue;
    list.push({
      assignmentId: r.assignmentId,
      workerId: r.workerId,
      workerName: w ? `${w.first_name} ${w.last_name}` : "Employee",
      staffId: w?.staff_id ?? "",
    });
    onLeave[key] = list;
  }

  return {
    week: buildRosterWeek({ weekStart: start, required, assignments, postNames, timeZone }),
    required,
    onLeave,
  };
}

export interface RosterCandidates {
  workers: CandidateWorker[];
  booked: BookedShift[];
  /** Approved and pending leave in the week (slice 4.5), for skipping and marking. */
  leave: LeaveSpan[];
}

/**
 * Everyone who could be rostered in the week (employed on some day of it), with their site
 * mappings, and every assignment they have from the day before the week to the day after (any
 * site), for overlaps and the week's hours, and the leave in the week (slice 4.5). Names and
 * staff IDs only.
 *
 * Slice HO.2: at a site the caller rosters for their team only (scope "team", a line manager at
 * their team's office), the people are their reportees, read through public.my_reportees. A line
 * manager doesn't read public.workers (slice 4.0), and a finance user who line-manages reads the
 * whole company there but may only roster their own team.
 */
export async function loadRosterCandidates(
  supabase: Client,
  organisationId: string,
  weekStart: string,
  site?: Pick<RosterSite, "id" | "kind"> & { scope?: RosterSite["scope"] },
  /** Slice 12.8d: the viewer's own records, never offered at a client's site. */
  ownWorkerIds: readonly string[] = [],
): Promise<RosterCandidates> {
  const start = mondayOf(weekStart);
  const end = weekEnd(start);
  const employedInWeek = (w: { start_date: string; end_date: string | null }) =>
    w.start_date <= end && (w.end_date === null || w.end_date >= start);
  const [workers, mappings, rows, leave, offices, offSpans] = await Promise.all([
    site?.scope === "team"
      ? loadTeamMembers(supabase, organisationId).then((members) =>
          members
            .map((m) => ({
              id: m.id,
              staff_id: m.staffId,
              first_name: m.firstName,
              last_name: m.lastName,
              start_date: m.startDate,
              end_date: m.endDate,
              status: m.status,
            }))
            .filter(employedInWeek),
        )
      : allPages(
          (from, to) =>
            supabase
              .from("workers")
              .select("id, staff_id, first_name, last_name, start_date, end_date, status")
              .eq("organisation_id", organisationId)
              .lte("start_date", end)
              .or(`end_date.is.null,end_date.gte.${start}`)
              .order("id")
              .range(from, to),
          "employees",
        ),
    allPages(
      (from, to) =>
        supabase
          .from("worker_assignments")
          .select("worker_id, site_id, effective_from, effective_to")
          .eq("organisation_id", organisationId)
          .not("site_id", "is", null)
          .lte("effective_from", end)
          .or(`effective_to.is.null,effective_to.gte.${start}`)
          .order("id")
          .range(from, to),
      "mappings",
    ),
    loadAssignments(supabase, organisationId, addDays(start, -1), addDays(end, 1)),
    loadRosterLeave(supabase, organisationId, start, end, site?.id),
    // Slice 6.11: the company's offices. Someone mapped only to an office this week isn't offered
    // for a client's shift (the database refuses it, MLHO6).
    supabase
      .from("sites")
      .select("id")
      .eq("organisation_id", organisationId)
      .eq("kind", "office")
      .limit(200)
      .then(({ data, error }) => {
        if (error) throw new Error(`Could not read offices: ${error.message}`);
        return new Set((data ?? []).map((s) => s.id));
      }),
    // Slice 12.9: who doesn't clock in. Off all week isn't offered; off some days is refused then.
    loadAttendanceOff(supabase, organisationId, start, end),
  ]);
  const offByWorker = new Map<string, { from: string; to: string }[]>();
  for (const o of offSpans) {
    offByWorker.set(o.workerId, [
      ...(offByWorker.get(o.workerId) ?? []),
      { from: o.from, to: o.to },
    ]);
  }
  const offAllWeek = (id: string) =>
    (offByWorker.get(id) ?? []).some((o) => o.from <= start && o.to >= end);

  const shiftPosts = await loadShiftPosts(supabase, organisationId, [
    ...new Set(rows.map((r) => r.shift_id)),
  ]);
  const postNames = await loadPostNames(supabase, organisationId, [
    ...new Set(shiftPosts.values()),
  ]);

  const mappingsByWorker = new Map<string, CandidateWorker["mappings"][number][]>();
  for (const m of mappings) {
    if (!m.site_id) continue;
    const list = mappingsByWorker.get(m.worker_id) ?? [];
    list.push({ siteId: m.site_id, from: m.effective_from, to: m.effective_to });
    mappingsByWorker.set(m.worker_id, list);
  }

  const officeOnly = (workerId: string) => {
    const list = mappingsByWorker.get(workerId) ?? [];
    return list.length > 0 && list.every((m) => offices.has(m.siteId));
  };

  // Slice HO.2: anyone can go on an office's shift (a field worker shows "not mapped here").
  const atOffice = site?.kind === "office";
  return {
    workers: workers
      .filter((w) => (atOffice || !officeOnly(w.id)) && !offAllWeek(w.id))
      .map((w) => ({
        id: w.id,
        staffId: w.staff_id,
        firstName: w.first_name,
        lastName: w.last_name,
        startDate: w.start_date,
        endDate: w.end_date,
        ended: w.status === "ended",
        mappings: mappingsByWorker.get(w.id) ?? [],
        ...(site?.kind === "client" && ownWorkerIds.includes(w.id) ? { own: true } : {}),
        ...(offByWorker.has(w.id) ? { attendanceOff: offByWorker.get(w.id) } : {}),
      }))
      .sort(
        (a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName),
      ),
    booked: rows.map((r) => ({
      workerId: r.worker_id,
      shiftId: r.shift_id,
      postName: postNames[shiftPosts.get(r.shift_id) ?? ""] ?? "another post",
      date: r.shift_date,
      startsAt: r.starts_at,
      endsAt: r.ends_at,
    })),
    leave,
  };
}

export interface TrayCard {
  postId: string;
  postName: string;
  date: string;
  startsAt: string;
  endsAt: string;
  open: number;
  suggestion: Suggestion | null;
}

/** The Uncovered tray: each uncovered post-day with its best suggestion (at most `limit`). */
export function trayCards(
  week: RosterWeek,
  siteId: string,
  candidates: RosterCandidates,
  settings: RosterSettings,
  today: string,
  /** The company's own words (slice 12.5). */
  say: Say,
  /** False with Clients and billing off (slice 12.8). */
  clientSites = true,
  limit = 40,
): TrayCard[] {
  return week.uncovered
    .filter((u) => u.date >= today)
    .slice(0, limit)
    .map((u) => ({
      ...u,
      suggestion: topSuggestion(
        {
          postId: u.postId,
          siteId,
          date: u.date,
          startsAt: u.startsAt,
          endsAt: u.endsAt,
          weekStart: week.weekStart,
        },
        candidates.workers,
        candidates.booked,
        {
          weeklyStandardMinutes: settings.weeklyStandardMinutes,
          timeZone: settings.timeZone,
          leave: candidates.leave,
          clientSites,
          say,
        },
      ),
    }));
}

/** "Copy last week" without copying: the same function as the copy, rolled back. */
export async function previewCopyLastWeek(
  supabase: Client,
  organisationId: string,
  siteId: string,
  weekStart: string,
): Promise<CopyWeekResult> {
  const { data, error } = await supabase.rpc("copy_last_week", {
    p_organisation_id: organisationId,
    p_site_id: siteId,
    p_week_start: weekStart,
    p_dry_run: true,
  });
  if (error) fromRosterDbError(error);
  return toCopyWeekResult(data, weekStart);
}

/**
 * The assignments a copy reads and writes against: last week's (the source) and this week's (what
 * is already there), at one site, as `id:worker:shift`, sorted. Lira's copy card pins them with
 * the dry run (slice L2.5 reviews, money L4 and security L6), so Confirm refuses when a row to
 * copy was swapped for another although the counts stayed the same.
 */
export async function copyWeekRowKeys(
  supabase: Client,
  organisationId: string,
  siteId: string,
  weekStart: string,
): Promise<string[]> {
  const start = mondayOf(weekStart);
  const rows = await loadAssignments(
    supabase,
    organisationId,
    addDays(start, -7),
    weekEnd(start),
    siteId,
  );
  return rows.map((r) => `${r.id}:${r.worker_id}:${r.shift_id}`).sort();
}

/**
 * The compact roster summary for one week across sites (dashboards and later the ops agent):
 * person-shifts required, covered and open per site. Counts only.
 */
export interface RosterSummary {
  weekStart: string;
  required: number;
  covered: number;
  open: number;
  sites: { siteId: string; siteName: string; required: number; covered: number; open: number }[];
}

export async function loadRosterSummary(
  supabase: Client,
  organisationId: string,
  today: string,
  weekStart?: string,
): Promise<RosterSummary> {
  const { weekStart: start, sites } = await loadRosterSiteWeeks(
    supabase,
    organisationId,
    today,
    weekStart,
  );
  const perSite = sites.map(({ siteId, siteName, week }) => ({
    siteId,
    siteName,
    ...week.totals,
  }));
  perSite.sort((a, b) => b.open - a.open || a.siteName.localeCompare(b.siteName));
  return {
    weekStart: start,
    required: perSite.reduce((s, x) => s + x.required, 0),
    covered: perSite.reduce((s, x) => s + x.covered, 0),
    open: perSite.reduce((s, x) => s + x.open, 0),
    sites: perSite,
  };
}

/**
 * One week's roster grid per site with requirements (the Roster screen's `buildRosterWeek`),
 * for the summary above and Lira's coverage against contract (L2.3). Worker names are left
 * blank: only counts are read from it.
 */
export async function loadRosterSiteWeeks(
  supabase: Client,
  organisationId: string,
  today: string,
  weekStart?: string,
): Promise<{
  weekStart: string;
  sites: {
    siteId: string;
    siteName: string;
    kind: RosterSite["kind"];
    scope: RosterScope;
    week: ReturnType<typeof buildRosterWeek>;
  }[];
}> {
  const start = mondayOf(weekStart ?? today);
  const end = weekEnd(start);
  const [requiredAll, rows, sites] = await Promise.all([
    loadRequiredShifts(supabase, organisationId, start, end),
    loadAssignments(supabase, organisationId, start, end),
    loadRosterSites(supabase, organisationId),
  ]);
  const shiftPosts = await loadShiftPosts(supabase, organisationId, [
    ...new Set(rows.map((r) => r.shift_id)),
  ]);
  // Only the sites the person rosters (slice HO.2: HR and line managers see offices only).
  const siteById = new Map(sites.map((s) => [s.id, s] as const));
  const siteIds = [...new Set(requiredAll.map((r) => r.siteId))].filter((id) => siteById.has(id));
  const perSite = siteIds.map((siteId) => {
    const week = buildRosterWeek({
      weekStart: start,
      timeZone: "Africa/Lagos",
      required: requiredAll
        .filter((r) => r.siteId === siteId)
        .map((r) => ({
          postId: r.postId,
          postName: r.postName,
          siteId: r.siteId,
          date: r.date,
          startsAt: r.startsAt,
          endsAt: r.endsAt,
          requiredCount: r.requiredCount,
        })),
      assignments: rows
        .filter((r) => r.site_id === siteId)
        .map((r) => ({
          id: r.id,
          shiftId: r.shift_id,
          postId: shiftPosts.get(r.shift_id) ?? "",
          date: r.shift_date,
          workerId: r.worker_id,
          workerName: "",
          staffId: "",
          startsAt: r.starts_at,
          endsAt: r.ends_at,
          mapped: true,
        })),
    });
    const site = siteById.get(siteId);
    return {
      siteId,
      siteName: site?.name ?? "",
      kind: site?.kind ?? "client",
      scope: site?.scope ?? "team",
      week,
    };
  });
  return { weekStart: start, sites: perSite };
}
