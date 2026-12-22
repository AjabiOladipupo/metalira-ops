import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { formatShiftHours, formatShortDay, timeIn } from "@/lib/roster";
import { exceptionLabels } from "@/lib/timesheets/approval";
import { formatMinutes } from "@/lib/timesheets/minutes";
import type { ReadContext } from "@/server/capabilities/types";
import {
  loadCrewQueueWith,
  readCrewLeave,
  type CrewDay,
  type CrewLeave,
} from "@/server/workforce/crew-team";
import { loadTimesheetSettings } from "@/server/workforce/timesheets-data";
import type { Database } from "@/types/db";

/**
 * A crew supervisor's reads for Lira (slice L2.21, docs/LIRA.md "What L2.21 built"). Each runs
 * with the supervisor's own client: the database narrows everything to their own crew
 * (private.my_supervised_crew_ids). Names and staff IDs go to the model, as for managers (owner
 * decision 6); pay, bank, tax, phone and location never do, and nor do ids: the card path reads
 * the ids again on the server. Every site is named with its client, because two pilot sites
 * share a name.
 */

type Client = SupabaseClient<Database>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const id = (v: unknown): string | null => (typeof v === "string" && UUID.test(v) ? v : null);

/** One shift, as crew_today returns it. */
export interface CrewTodayShift {
  assignmentId: string;
  siteId: string;
  siteName: string;
  clientName: string;
  postName: string;
  startsAt: string;
  endsAt: string;
  /** Inside the clock-in window now (2 hours before the start to 4 hours after the end). */
  now: boolean;
}

export interface CrewTodayMember {
  workerId: string;
  firstName: string;
  lastName: string;
  staffId: string | null;
  onLeave: boolean;
  leaveType: string | null;
  shift: CrewTodayShift | null;
  lastPunch: { id: string; kind: "in" | "out"; at: string; bySupervisor: boolean } | null;
  lateNotIn: boolean;
}

export interface CrewToday {
  today: string;
  shiftsEnabled: boolean;
  locationConsent: boolean;
  crewSize: number;
  myShift: {
    siteId: string;
    siteName: string;
    clientName: string;
    postName: string;
    startsAt: string;
    endsAt: string;
    hasGeofence: boolean;
  } | null;
  crew: CrewTodayMember[];
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** crew_today's answer, checked field by field (unknown shapes drop out, never throw). */
export function parseCrewToday(value: unknown): CrewToday {
  const r = record(value);
  const own = record(r.my_shift);
  const myShift =
    id(own.site_id) && str(own.starts_at) && str(own.ends_at)
      ? {
          siteId: own.site_id as string,
          siteName: str(own.site_name) ?? "",
          clientName: str(own.client_name) ?? "",
          postName: str(own.post_name) ?? "",
          startsAt: own.starts_at as string,
          endsAt: own.ends_at as string,
          hasGeofence: own.has_geofence === true,
        }
      : null;
  const crew: CrewTodayMember[] = [];
  for (const raw of Array.isArray(r.crew) ? r.crew : []) {
    const m = record(raw);
    const workerId = id(m.worker_id);
    if (!workerId) continue;
    const s = record(m.shift);
    const p = record(m.last_punch);
    crew.push({
      workerId,
      firstName: str(m.first_name) ?? "",
      lastName: str(m.last_name) ?? "",
      staffId: str(m.staff_id),
      onLeave: m.on_leave === true,
      leaveType: str(m.leave_type),
      shift:
        id(s.assignment_id) && id(s.site_id) && str(s.starts_at) && str(s.ends_at)
          ? {
              assignmentId: s.assignment_id as string,
              siteId: s.site_id as string,
              siteName: str(s.site_name) ?? "",
              clientName: str(s.client_name) ?? "",
              postName: str(s.post_name) ?? "",
              startsAt: s.starts_at as string,
              endsAt: s.ends_at as string,
              now: s.now === true,
            }
          : null,
      lastPunch:
        id(p.id) && (p.kind === "in" || p.kind === "out") && str(p.at)
          ? {
              id: p.id as string,
              kind: p.kind,
              at: p.at as string,
              bySupervisor: p.by_supervisor === true,
            }
          : null,
      lateNotIn: m.late_not_in === true,
    });
  }
  return {
    today: str(r.today) ?? "",
    shiftsEnabled: r.shifts_enabled !== false,
    locationConsent: r.location_consent === true,
    crewSize: typeof r.crew_size === "number" ? r.crew_size : crew.length,
    myShift,
    crew,
  };
}

/** The crew today, read as the supervisor (crew_today). */
export async function loadCrewToday(supabase: Client, organisationId: string): Promise<CrewToday> {
  const { data, error } = await supabase.rpc("crew_today", { p_organisation_id: organisationId });
  if (error) throw new Error(`Could not read the crew (${error.code})`);
  return parseCrewToday(data);
}

/** "Floor crew at Apapa Warehouse 1 (Coastline Logistics)". */
export function placeOf(post: string | null, site: string | null, client: string | null): string {
  const at = site ? (client ? `${site} (${client})` : site) : null;
  return [post, at].filter(Boolean).join(" at ");
}

export function fullName(m: Pick<CrewTodayMember, "firstName" | "lastName">): string {
  return `${m.firstName} ${m.lastName}`.trim() || "Unnamed";
}

/** What the model gets from crew.today: names, staff IDs, shifts and punches; no ids. */
export function crewTodayForModel(crew: CrewToday, timeZone: string) {
  return {
    today: crew.today,
    clockInOn: crew.shiftsEnabled,
    youAgreedToShareLocation: crew.locationConsent,
    yourShiftNow: crew.myShift
      ? {
          place: placeOf(crew.myShift.postName, crew.myShift.siteName, crew.myShift.clientName),
          hours: formatShiftHours(crew.myShift.startsAt, crew.myShift.endsAt, timeZone),
          siteHasGeofence: crew.myShift.hasGeofence,
        }
      : null,
    crewSize: crew.crewSize,
    crew: crew.crew.map((m) => ({
      name: fullName(m),
      staffId: m.staffId,
      today: m.onLeave
        ? `On leave${m.leaveType ? ` (${m.leaveType})` : ""}`
        : m.shift
          ? `${placeOf(m.shift.postName, m.shift.siteName, m.shift.clientName)} · ${formatShiftHours(m.shift.startsAt, m.shift.endsAt, timeZone)}`
          : "Off",
      lastPunch: m.lastPunch
        ? `${m.lastPunch.kind === "in" ? "Clocked in" : "Clocked out"} ${timeIn(m.lastPunch.at, timeZone)}${m.lastPunch.bySupervisor ? " by supervisor" : ""}`
        : "No clock-in today",
      lateAndNotIn: m.lateNotIn,
    })),
  };
}

/** The `crew.today` read. */
export async function crewTodayRead(ctx: ReadContext) {
  const [crew, settings] = await Promise.all([
    loadCrewToday(ctx.supabase, ctx.organisationId),
    loadTimesheetSettings(ctx.supabase, ctx.organisationId),
  ]);
  return crewTodayForModel(crew, settings.timeZone);
}

/** At most this many days or requests reach the model; the rest is a count. */
export const MAX_READ_ROWS = 30;

async function dayClients(supabase: Client, organisationId: string): Promise<Map<string, string>> {
  const { data, error } = await supabase.rpc("crew_day_clients", {
    p_organisation_id: organisationId,
  });
  if (error) return new Map();
  // A day with no site has no client (null from the database despite the generated type).
  return new Map(
    (data ?? [])
      .filter((r) => typeof r.client_name === "string" && r.client_name !== "")
      .map((r) => [r.line_id, r.client_name]),
  );
}

/** One crew day as the model sees it: no line id. */
export function dayForModel(day: CrewDay, client: string | null, timeZone: string) {
  const flags = exceptionLabels(day.exceptions.filter((e) => e !== "supervisor"));
  return {
    name: day.workerName,
    staffId: day.staffId,
    date: formatShortDay(day.workDate),
    status: day.status === "disputed" ? "Disputed" : day.running ? "Still running" : "To approve",
    place: placeOf(day.postName, day.siteName, client),
    shift:
      day.startsAt && day.endsAt
        ? formatShiftHours(day.startsAt, day.endsAt, timeZone)
        : "No shift",
    worked: formatMinutes(day.workedMinutes),
    overtime: day.otMinutes > 0 ? formatMinutes(day.otMinutes) : null,
    flags,
    needsReview: day.needsReview,
    // The worker's own words stay on My team: the model only learns that there is a note
    // (security review L2).
    ...(day.disputeReason ? { hasWorkerNote: true } : {}),
  };
}

function capped<T>(rows: T[]): { rows: T[]; more: string | null } {
  if (rows.length <= MAX_READ_ROWS) return { rows, more: null };
  return { rows: rows.slice(0, MAX_READ_ROWS), more: `and ${rows.length - MAX_READ_ROWS} more` };
}

/** The `crew_team.days` read: pending and disputed days after the 35-day refresh. */
export async function crewDaysRead(ctx: ReadContext) {
  const queue = await loadCrewQueueWith(ctx.supabase, ctx.organisationId, "worker");
  if (!queue.shiftsEnabled) return { clockInOn: false, days: [], more: null };
  const clients = await dayClients(ctx.supabase, ctx.organisationId);
  const { rows, more } = capped(queue.days);
  return {
    refreshed: queue.refreshed,
    total: queue.days.length,
    days: rows.map((d) => dayForModel(d, clients.get(d.id) ?? null, queue.timeZone)),
    more,
  };
}

/** One leave request at step 1, as the model sees it: no request id, no reason text. */
export function leaveForModel(request: CrewLeave) {
  return {
    name: request.workerName,
    type: request.leaveTypeName,
    from: formatShortDay(request.startDate),
    to: formatShortDay(request.endDate),
    days: request.days,
    balanceBefore: request.balance,
    otherPendingDays: request.otherPending,
    balanceAfter: Math.max(request.balance - request.otherPending - request.days, 0),
    shiftsThatWouldOpen: request.openShifts.length,
    needsCertificate: request.needsCertificate,
  };
}

/** The `crew_team.leave` read: the crew's leave waiting for the supervisor at step 1. */
export async function crewLeaveRead(ctx: ReadContext) {
  const leave = await readCrewLeave(ctx.supabase, ctx.organisationId);
  const { rows, more } = capped(leave);
  return {
    total: leave.length,
    requests: rows.map(leaveForModel),
    more,
    note: "You decide step 1. HR decides next.",
  };
}
