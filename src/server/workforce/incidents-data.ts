import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { addDays, todayIn } from "@/lib/dates";
import {
  INCIDENT_SEVERITIES,
  type IncidentNoteKind,
  type IncidentSeverity,
  type IncidentSource,
  type IncidentStatus,
} from "@/lib/incidents";
import { clientSitesOffered } from "@/server/sites/billing-scope";
import type { Database } from "@/types/db";

import { incidentTimeZone } from "./incidents";

/**
 * Incidents and occurrences (slice L2.17): the reads. Every loader reads with the caller's own
 * Supabase client, so row-level security decides what they see: owner, admin and ops_manager
 * every incident; a line manager their team's sites. Workers never read the table: the worker
 * app reads through public.my_worker_incidents (`loadWorkerIncidents`), a worker's own reports by
 * title and, for a crew supervisor, workers' app reports at their crew's sites with the words and
 * photos. Notes are read by managers only.
 *
 * - `loadIncidents` and `loadIncident`: the list and detail screens.
 * - `loadIncidentSummary`: Lira's `incidents.summary`, counts by kind and severity and a short
 *   list with no words from the report (workers' free text never reaches the model: it is
 *   untrusted, as a timesheet dispute note is), no reporter, no place on the map.
 * - `loadSharedIncidentsForClient`: what the monthly client service report (L2.12) prints: only
 *   incidents marked "share with client", with the summary the person who shared it wrote, never
 *   the report's own words or who reported it.
 */

type Client = SupabaseClient<Database>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface IncidentListRow {
  id: string;
  siteId: string;
  siteName: string;
  occurredAt: string;
  kindName: string;
  severity: IncidentSeverity;
  title: string;
  status: IncidentStatus;
  clientVisible: boolean;
  source: IncidentSource;
  reporterName: string | null;
  photoCount: number;
}

export interface IncidentFilters {
  status?: IncidentStatus | "all";
  siteId?: string | null;
  severity?: IncidentSeverity | null;
  /** Company days, inclusive. */
  from?: string | null;
  to?: string | null;
}

const LIST_COLUMNS =
  "id, site_id, occurred_at, current_severity, title, status, client_visible, source, photo_count, sites ( name ), kind:incident_kinds!incidents_current_kind_fkey ( name ), reporter:workers!incidents_reporter_fkey ( first_name, last_name )" as const;

function asSeverity(value: string): IncidentSeverity {
  return (INCIDENT_SEVERITIES as readonly string[]).includes(value)
    ? (value as IncidentSeverity)
    : "low";
}

function personName(row: { first_name: string; last_name: string } | null): string | null {
  return row ? `${row.first_name} ${row.last_name}`.trim() : null;
}

/** The instant a company day starts, as an ISO string (the zone's midnight). */
export function dayStart(day: string, timeZone: string): string {
  // Midnight in the zone: try the UTC midnight, then correct by the zone's offset at that time.
  const utc = new Date(`${day}T00:00:00Z`);
  const wall = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  }).format(utc);
  const [h, m] = wall.split(":").map(Number) as [number, number];
  const offsetMinutes = h >= 12 ? (h - 24) * 60 + m : h * 60 + m;
  return new Date(utc.getTime() - offsetMinutes * 60_000).toISOString();
}

/** The list, newest first, at most `limit` (200). */
export async function loadIncidents(
  supabase: Client,
  organisationId: string,
  filters: IncidentFilters = {},
  limit = 200,
): Promise<IncidentListRow[]> {
  const timeZone = await incidentTimeZone(supabase, organisationId);
  let query = supabase
    .from("incidents")
    .select(LIST_COLUMNS)
    .eq("organisation_id", organisationId)
    .order("occurred_at", { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 200));
  if (filters.status && filters.status !== "all") query = query.eq("status", filters.status);
  if (filters.siteId && UUID.test(filters.siteId)) query = query.eq("site_id", filters.siteId);
  if (filters.severity) query = query.eq("current_severity", filters.severity);
  if (filters.from) query = query.gte("occurred_at", dayStart(filters.from, timeZone));
  if (filters.to) query = query.lt("occurred_at", dayStart(addDays(filters.to, 1), timeZone));
  const { data, error } = await query;
  if (error) throw new Error(`Could not read incidents (${error.code})`);
  return (data ?? []).map((row) => ({
    id: row.id,
    siteId: row.site_id,
    siteName: row.sites?.name ?? "A site",
    occurredAt: row.occurred_at,
    kindName: row.kind?.name ?? "Other",
    severity: asSeverity(row.current_severity),
    title: row.title,
    status: row.status === "closed" ? "closed" : "open",
    clientVisible: row.client_visible,
    source: row.source as IncidentSource,
    reporterName: personName(row.reporter),
    photoCount: row.photo_count,
  }));
}

/** Open incidents and open high-severity ones, for the page's banner and Live attendance. */
export async function loadOpenIncidentCounts(
  supabase: Client,
  organisationId: string,
): Promise<{ open: number; openHigh: number }> {
  const [open, high] = await Promise.all([
    supabase
      .from("incidents")
      .select("id", { count: "exact", head: true })
      .eq("organisation_id", organisationId)
      .eq("status", "open"),
    supabase
      .from("incidents")
      .select("id", { count: "exact", head: true })
      .eq("organisation_id", organisationId)
      .eq("status", "open")
      .eq("current_severity", "high"),
  ]);
  if (open.error) throw new Error(`Could not count incidents (${open.error.code})`);
  if (high.error) throw new Error(`Could not count incidents (${high.error.code})`);
  return { open: open.count ?? 0, openHigh: high.count ?? 0 };
}

export interface IncidentNoteView {
  id: string;
  kind: IncidentNoteKind;
  body: string | null;
  reason: string | null;
  newSeverity: IncidentSeverity | null;
  newKindName: string | null;
  authorName: string | null;
  createdAt: string;
}

export interface IncidentPhotoView {
  id: string;
  position: number;
}

export interface IncidentDetail extends IncidentListRow {
  reportedAt: string;
  description: string;
  reportedSeverity: IncidentSeverity;
  reportedKindName: string;
  currentKindId: string;
  clientSummary: string | null;
  closedAt: string | null;
  siteKind: "client" | "office";
  clientName: string | null;
  clientId: string | null;
  /**
   * The reporter said it is about their supervisor (owner, 4 Dec 2026, FU.1): no crew supervisor
   * reads it, and the person named never reads it as a line manager.
   */
  aboutSupervisor: boolean;
  notes: IncidentNoteView[];
  photos: IncidentPhotoView[];
}

/** One incident with its notes and photos, or null when the caller can't read it. */
export async function loadIncident(
  supabase: Client,
  organisationId: string,
  incidentId: string,
): Promise<IncidentDetail | null> {
  if (!UUID.test(incidentId)) return null;
  const { data: row, error } = await supabase
    .from("incidents")
    .select(
      `${LIST_COLUMNS}, reported_at, description, severity, current_kind_id, client_summary, closed_at, about_supervisor, reported_kind:incident_kinds!incidents_kind_fkey ( name ), site:sites ( kind, client_id, clients ( name ) )`,
    )
    .eq("organisation_id", organisationId)
    .eq("id", incidentId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the incident (${error.code})`);
  if (!row) return null;
  const [notes, photos] = await Promise.all([
    supabase
      .from("incident_notes")
      .select(
        "id, kind, body, reason, new_severity, author_id, created_at, new_kind:incident_kinds!incident_notes_new_kind_fkey ( name )",
      )
      .eq("organisation_id", organisationId)
      .eq("incident_id", incidentId)
      .order("created_at")
      .limit(500),
    supabase
      .from("incident_photos")
      .select("id, position")
      .eq("organisation_id", organisationId)
      .eq("incident_id", incidentId)
      .order("position"),
  ]);
  if (notes.error) throw new Error(`Could not read the notes (${notes.error.code})`);
  if (photos.error) throw new Error(`Could not read the photos (${photos.error.code})`);
  const authors = [...new Set((notes.data ?? []).map((n) => n.author_id))];
  const names = new Map<string, string>();
  if (authors.length > 0) {
    const { data: profiles } = await supabase
      .from("profiles")
      .select("user_id, full_name")
      .in("user_id", authors);
    for (const p of profiles ?? []) if (p.full_name) names.set(p.user_id, p.full_name);
  }
  return {
    id: row.id,
    siteId: row.site_id,
    siteName: row.sites?.name ?? "A site",
    occurredAt: row.occurred_at,
    kindName: row.kind?.name ?? "Other",
    severity: asSeverity(row.current_severity),
    title: row.title,
    status: row.status === "closed" ? "closed" : "open",
    clientVisible: row.client_visible,
    source: row.source as IncidentSource,
    reporterName: personName(row.reporter),
    photoCount: row.photo_count,
    reportedAt: row.reported_at,
    description: row.description,
    reportedSeverity: asSeverity(row.severity),
    reportedKindName: row.reported_kind?.name ?? "Other",
    currentKindId: row.current_kind_id,
    clientSummary: row.client_summary,
    closedAt: row.closed_at,
    siteKind: row.site?.kind === "office" ? "office" : "client",
    clientId: row.site?.client_id ?? null,
    clientName: row.site?.clients?.name ?? null,
    aboutSupervisor: row.about_supervisor,
    notes: (notes.data ?? []).map((n) => ({
      id: n.id,
      kind: n.kind as IncidentNoteKind,
      body: n.body,
      reason: n.reason,
      newSeverity: n.new_severity ? asSeverity(n.new_severity) : null,
      newKindName: n.new_kind?.name ?? null,
      authorName: names.get(n.author_id) ?? null,
      createdAt: n.created_at,
    })),
    photos: (photos.data ?? []).map((p) => ({ id: p.id, position: p.position })),
  };
}

export interface IncidentSiteOption {
  id: string;
  /** "Apapa Warehouse 1 · Coastline Logistics", or "Head office · Your office". */
  label: string;
  clientId: string | null;
  status: string;
}

/**
 * The sites and offices the manager reads, for the filters and the log form, placeholders left
 * out ("No fixed site" takes no incidents). RLS decides which; the database checks again when
 * an incident is logged (a line manager only at their own sites).
 */
export async function loadIncidentSites(
  supabase: Client,
  organisationId: string,
): Promise<IncidentSiteOption[]> {
  let query = supabase
    .from("sites")
    .select("id, name, kind, status, client_id, is_placeholder, clients ( name )")
    .eq("organisation_id", organisationId)
    .eq("is_placeholder", false);
  if (!(await clientSitesOffered(supabase, organisationId))) query = query.eq("kind", "office");
  const { data, error } = await query.order("name").limit(500);
  if (error) throw new Error(`Could not read sites (${error.code})`);
  return (data ?? []).map((s) => ({
    id: s.id,
    label:
      s.kind === "office"
        ? `${s.name} · Your office`
        : s.clients?.name
          ? `${s.name} · ${s.clients.name}`
          : s.name,
    clientId: s.client_id,
    status: s.status,
  }));
}

export interface IncidentKindRow {
  id: string;
  name: string;
  status: "active" | "archived";
}

/** The company's kinds, active first, in their order. */
export async function loadIncidentKinds(
  supabase: Client,
  organisationId: string,
): Promise<IncidentKindRow[]> {
  const { data, error } = await supabase
    .from("incident_kinds")
    .select("id, name, status, sort_order")
    .eq("organisation_id", organisationId)
    .order("sort_order")
    .order("name")
    .limit(100);
  if (error) throw new Error(`Could not read incident kinds (${error.code})`);
  return (data ?? [])
    .map((k) => ({
      id: k.id,
      name: k.name,
      status: (k.status === "archived" ? "archived" : "active") as IncidentKindRow["status"],
    }))
    .sort((a, b) => (a.status === b.status ? 0 : a.status === "active" ? -1 : 1));
}

// ---------------------------------------------------------------------------------------------
// Lira: incidents.summary
// ---------------------------------------------------------------------------------------------

export const incidentsSummaryInput = z.object({
  site: z
    .string()
    .trim()
    .max(120)
    .optional()
    .describe("A site or office by name, as the person said it. Leave out for every site."),
  days: z.coerce
    .number()
    .int()
    .min(1)
    .max(31)
    .optional()
    .describe("How many days back, today included: 7 for this week (default), up to 31."),
});

export interface IncidentSummary {
  from: string;
  to: string;
  site: string | null;
  total: number;
  open: number;
  byKind: { kind: string; count: number }[];
  bySeverity: Record<IncidentSeverity, number>;
  bySite: { site: string; count: number; high: number }[];
  /** The latest high-severity or open incidents, with no words from the report. */
  latest: {
    when: string;
    site: string;
    kind: string;
    severity: IncidentSeverity;
    status: IncidentStatus;
    sharedWithClient: boolean;
  }[];
  note?: string;
}

const nameKey = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Counts by kind, severity and site over the last `days` (default 7), read as the person. Never
 * the title, description, notes, reporter or a place: only the company's own kind and site names.
 */
export async function loadIncidentSummary(
  supabase: Client,
  organisationId: string,
  input: z.output<typeof incidentsSummaryInput>,
): Promise<IncidentSummary> {
  const timeZone = await incidentTimeZone(supabase, organisationId);
  const to = todayIn(timeZone);
  const from = addDays(to, -((input.days ?? 7) - 1));
  let siteId: string | null = null;
  let siteName: string | null = null;
  if (input.site) {
    const { data: sites, error } = await supabase
      .from("sites")
      .select("id, name")
      .eq("organisation_id", organisationId)
      .eq("is_placeholder", false)
      .limit(1000);
    if (error) throw new Error(`Could not read sites (${error.code})`);
    const wanted = nameKey(input.site);
    const exact = (sites ?? []).filter((s) => nameKey(s.name) === wanted);
    const partial =
      exact.length > 0 ? exact : (sites ?? []).filter((s) => nameKey(s.name).includes(wanted));
    if (partial.length === 0) {
      return {
        from,
        to,
        site: input.site,
        total: 0,
        open: 0,
        byKind: [],
        bySeverity: { low: 0, medium: 0, high: 0 },
        bySite: [],
        latest: [],
        note: "No site by that name was found among the sites you can see.",
      };
    }
    if (partial.length > 1 && exact.length !== 1) {
      return {
        from,
        to,
        site: input.site,
        total: 0,
        open: 0,
        byKind: [],
        bySeverity: { low: 0, medium: 0, high: 0 },
        bySite: [],
        latest: [],
        note: `More than one site matches: ${partial
          .slice(0, 5)
          .map((s) => s.name)
          .join(", ")}. Ask again with the full name.`,
      };
    }
    siteId = partial[0]!.id;
    siteName = partial[0]!.name;
  }
  let query = supabase
    .from("incidents")
    .select(
      "occurred_at, current_severity, status, client_visible, sites ( name ), kind:incident_kinds!incidents_current_kind_fkey ( name )",
    )
    .eq("organisation_id", organisationId)
    .gte("occurred_at", dayStart(from, timeZone))
    .lt("occurred_at", dayStart(addDays(to, 1), timeZone))
    .order("occurred_at", { ascending: false })
    .limit(2000);
  if (siteId) query = query.eq("site_id", siteId);
  const { data, error } = await query;
  if (error) throw new Error(`Could not read incidents (${error.code})`);
  const rows = data ?? [];
  const byKind = new Map<string, number>();
  const bySite = new Map<string, { count: number; high: number }>();
  const bySeverity: Record<IncidentSeverity, number> = { low: 0, medium: 0, high: 0 };
  let open = 0;
  for (const r of rows) {
    const severity = asSeverity(r.current_severity);
    const kind = r.kind?.name ?? "Other";
    const site = r.sites?.name ?? "A site";
    byKind.set(kind, (byKind.get(kind) ?? 0) + 1);
    const s = bySite.get(site) ?? { count: 0, high: 0 };
    s.count += 1;
    if (severity === "high") s.high += 1;
    bySite.set(site, s);
    bySeverity[severity] += 1;
    if (r.status === "open") open += 1;
  }
  const latest = rows
    .filter((r) => r.status === "open" || r.current_severity === "high")
    .slice(0, 10)
    .map((r) => ({
      when: r.occurred_at,
      site: r.sites?.name ?? "A site",
      kind: r.kind?.name ?? "Other",
      severity: asSeverity(r.current_severity),
      status: (r.status === "closed" ? "closed" : "open") as IncidentStatus,
      sharedWithClient: r.client_visible,
    }));
  return {
    from,
    to,
    site: siteName,
    total: rows.length,
    open,
    byKind: [...byKind.entries()]
      .map(([kind, count]) => ({ kind, count }))
      .sort((a, b) => b.count - a.count),
    bySeverity,
    bySite: [...bySite.entries()]
      .map(([site, v]) => ({ site, ...v }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 20),
    latest,
    ...(rows.length === 0 ? { note: "No incidents logged in this period." } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// The client service report (L2.12): incidents shared with the client
// ---------------------------------------------------------------------------------------------

export interface SharedIncident {
  occurredAt: string;
  siteName: string;
  kindName: string;
  severity: IncidentSeverity;
  /** The summary the person who shared it wrote for the client. Never the report's words. */
  summary: string;
  status: IncidentStatus;
  closedAt: string | null;
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * Incidents marked "share with client" at one client's sites in one calendar month ("2026-11",
 * the company's time zone), oldest first. Read under the caller's own RLS (the report's readers,
 * owner and ops_manager, read every incident). Only what was shared: the time, the site, the kind,
 * the severity, the status and the summary written for the client; never the title, the
 * description, the notes, the photos or who reported it.
 */
export async function loadSharedIncidentsForClient(
  supabase: Client,
  organisationId: string,
  clientId: string,
  month: string,
): Promise<SharedIncident[]> {
  if (!UUID.test(clientId) || !MONTH.test(month)) return [];
  const timeZone = await incidentTimeZone(supabase, organisationId);
  const first = `${month}-01`;
  const [y, m] = month.split("-").map(Number) as [number, number];
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  const { data: sites, error: siteError } = await supabase
    .from("sites")
    .select("id")
    .eq("organisation_id", organisationId)
    .eq("client_id", clientId)
    .limit(1000);
  if (siteError) throw new Error(`Could not read sites (${siteError.code})`);
  const siteIds = (sites ?? []).map((s) => s.id);
  if (siteIds.length === 0) return [];
  const { data, error } = await supabase
    .from("incidents")
    .select(
      "occurred_at, current_severity, status, closed_at, client_summary, sites ( name ), kind:incident_kinds!incidents_current_kind_fkey ( name )",
    )
    .eq("organisation_id", organisationId)
    .eq("client_visible", true)
    .in("site_id", siteIds)
    .gte("occurred_at", dayStart(first, timeZone))
    .lt("occurred_at", dayStart(next, timeZone))
    .order("occurred_at")
    .limit(500);
  if (error) throw new Error(`Could not read shared incidents (${error.code})`);
  return (data ?? [])
    .filter((r) => r.client_summary !== null)
    .map((r) => ({
      occurredAt: r.occurred_at,
      siteName: r.sites?.name ?? "A site",
      kindName: r.kind?.name ?? "Other",
      severity: asSeverity(r.current_severity),
      summary: r.client_summary!,
      status: (r.status === "closed" ? "closed" : "open") as IncidentStatus,
      closedAt: r.closed_at,
    }));
}

// ---------------------------------------------------------------------------------------------
// The worker app
// ---------------------------------------------------------------------------------------------

const contextSchema = z.object({
  worker_id: z.uuid(),
  left: z.boolean(),
  shifts_enabled: z.boolean(),
  supervisor: z.boolean(),
  photo_consent: z.boolean(),
  sites: z.array(z.object({ id: z.uuid(), name: z.string() })),
  kinds: z.array(z.object({ id: z.uuid(), name: z.string() })),
});

export interface WorkerIncidentContext {
  workerId: string;
  left: boolean;
  shiftsEnabled: boolean;
  supervisor: boolean;
  /** An open agreement to the incident photo notice (owner, 4 Dec 2026). */
  photoConsent: boolean;
  sites: { id: string; name: string }[];
  kinds: { id: string; name: string }[];
}

/** The report screen's choices, with the worker's own session. */
export async function loadWorkerIncidentContext(
  supabase: Client,
  organisationId: string,
): Promise<WorkerIncidentContext> {
  const { data, error } = await supabase.rpc("my_incident_context", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not load the report screen (${error.code})`);
  const ctx = contextSchema.parse(data);
  return {
    workerId: ctx.worker_id,
    left: ctx.left,
    shiftsEnabled: ctx.shifts_enabled,
    supervisor: ctx.supervisor,
    photoConsent: ctx.photo_consent,
    sites: ctx.sites,
    kinds: ctx.kinds,
  };
}

export interface WorkerIncidentRow {
  id: string;
  occurredAt: string;
  siteId: string;
  siteName: string | null;
  kindName: string;
  severity: IncidentSeverity;
  title: string;
  status: IncidentStatus;
  mine: boolean;
  /**
   * A crew supervisor's view of a worker's report at their crew's sites (owner, 4 Dec 2026): the
   * words and the photos. Null and empty in the worker's own list.
   */
  description: string | null;
  photos: { id: string; position: number }[];
}

const workerIncidentsSchema = z.array(
  z.object({
    id: z.uuid(),
    site_id: z.uuid(),
    site_name: z.string().nullable(),
    occurred_at: z.string(),
    kind_name: z.string().nullable(),
    severity: z.string(),
    title: z.string(),
    status: z.string(),
    mine: z.boolean(),
    description: z.string().nullable(),
    photos: z.array(z.object({ id: z.uuid(), position: z.number().int() })),
  }),
);

/**
 * The worker's own reports (titles only) and, for a crew supervisor, the reports workers sent from
 * the app at their crew's sites, with the words and photos, from the last 14 days, newest first
 * (at most 30). Read through public.my_worker_incidents with the worker's own session: workers
 * never read the incidents table itself (security review M1), so the notes, the client's summary
 * and anything a manager logged stay out.
 */
export async function loadWorkerIncidents(
  supabase: Client,
  organisationId: string,
): Promise<WorkerIncidentRow[]> {
  const { data, error } = await supabase.rpc("my_worker_incidents", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read incidents (${error.code})`);
  return workerIncidentsSchema.parse(data ?? []).map((r) => ({
    id: r.id,
    occurredAt: r.occurred_at,
    siteId: r.site_id,
    siteName: r.site_name,
    kindName: r.kind_name ?? "Other",
    severity: asSeverity(r.severity),
    title: r.title,
    status: (r.status === "closed" ? "closed" : "open") as IncidentStatus,
    mine: r.mine,
    description: r.description,
    photos: r.photos,
  }));
}
