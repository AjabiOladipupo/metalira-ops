import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";

import {
  departmentOptions,
  departmentPaths,
  parentLabel,
  type DepartmentNode,
  type DepartmentRef,
} from "@/lib/departments";
import { compareSiteOptions, isOffice, siteLabel } from "@/lib/office-sites";
import { canReadPay } from "@/lib/pay-access";
import {
  EMPTY_FILTERS,
  appRoleOf,
  matchesPeopleFilters,
  normaliseTitle,
  withOfferedGroup,
  withOfferedOwnFilters,
  type AppRole,
  type FilterOption,
  type PeopleFilterOptions,
  type PeopleFilters,
} from "@/lib/people-filters";
import { hasAnyPack, type Access } from "@/lib/access";
import { MANAGER_ROLES, ROLE_LABELS, isRole, type ManagerRole, type Role } from "@/lib/roles";
import {
  encodeLineManager,
  fullName,
  missingPlaces,
  WORKER_CATEGORY_OPTIONS,
  type EmploymentType,
  type LineManagerRef,
  type MissingPlace,
  type PayType,
  type WorkerCategory,
} from "@/lib/people";
import type { Kobo } from "@/lib/money";
import { clientSitesOffered } from "@/server/sites/billing-scope";
import type { Database } from "@/types/db";

import { groupWorkerIds, loadGroups } from "./groups";
import { loadOwnFilters } from "./own-fields";
import { listPayRates, koboFromText, type PayRateVersion } from "./pay-rates";
import { loadTeamMember } from "./team";

/**
 * Reads for the People screens (slice 1.5). Every query runs with the signed-in user's own
 * client and is scoped to the active organisation, so RLS decides what each role sees (line
 * managers see only their reportees and no pay; ops_manager and finance read without writing).
 *
 * Personal data never leaves here in clear: lists read the `_last4` columns, and the profile
 * turns each `_enc` column into "on file or not" before returning. Full values are revealed one
 * at a time through `revealPii` (src/server/people/pii-access.ts), which audits each reveal.
 */

type Client = SupabaseClient<Database>;

const PAGE = 1000;

/** Every row a query returns, a page at a time (PostgREST caps one read at 1000 rows). */
async function readAll<T>(
  what: string,
  page: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: PostgrestError | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(`Could not read ${what}: ${error.message}`);
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) return rows;
  }
}

// ---------------------------------------------------------------------------
// Names of the things a worker points at
// ---------------------------------------------------------------------------

export interface ManagerUser {
  membershipId: string;
  name: string;
  role: Role;
}

/**
 * Manager-app users who can be a line manager without being on the worker list (owner decision
 * 3): a manager role and no worker record. Named from their profile; a user with no name yet is
 * shown by role.
 */
export async function loadManagerUsers(
  supabase: Client,
  organisationId: string,
): Promise<ManagerUser[]> {
  const { data, error } = await supabase
    .from("memberships")
    .select("id, user_id, role")
    .eq("organisation_id", organisationId)
    .in("role", [...MANAGER_ROLES])
    .is("worker_id", null);
  if (error) throw new Error(`Could not read managers: ${error.message}`);
  const memberships = data ?? [];
  if (memberships.length === 0) return [];

  const { data: profiles, error: profileError } = await supabase
    .from("profiles")
    .select("user_id, full_name")
    .in(
      "user_id",
      memberships.map((m) => m.user_id),
    );
  if (profileError) throw new Error(`Could not read manager names: ${profileError.message}`);
  const names = new Map((profiles ?? []).map((p) => [p.user_id, p.full_name?.trim() || null]));

  return memberships
    .flatMap((m) =>
      isRole(m.role)
        ? [
            {
              membershipId: m.id,
              role: m.role,
              name: names.get(m.user_id) ?? `${ROLE_LABELS[m.role]} (no name yet)`,
            },
          ]
        : [],
    )
    .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
}

interface NamedRow {
  id: string;
  name: string;
}

async function loadNames(
  supabase: Client,
  table: "sites" | "projects" | "clients",
  organisationId: string,
): Promise<Map<string, string>> {
  if (table === "sites") return loadSiteNames(supabase, organisationId);
  const rows = await readAll<NamedRow>(table, (from, to) =>
    supabase
      .from(table)
      .select("id, name")
      .eq("organisation_id", organisationId)
      .order("id")
      .range(from, to),
  );
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** A department as the lists read it: its name, what it sits under and its head. */
export interface DepartmentRecord extends DepartmentNode {
  headWorkerId: string | null;
  /** When it last changed: a form saves only while it still reads the same (slice 12.6). */
  updatedAt: string;
}

/** The company's departments, as the caller may read them (row-level security). */
export async function loadDepartments(
  supabase: Client,
  organisationId: string,
): Promise<DepartmentRecord[]> {
  const rows = await readAll<{
    id: string;
    name: string;
    parent_id: string | null;
    head_worker_id: string | null;
    updated_at: string;
  }>("departments", (from, to) =>
    supabase
      .from("departments")
      .select("id, name, parent_id, head_worker_id, updated_at")
      .eq("organisation_id", organisationId)
      .order("id")
      .range(from, to),
  );
  return rows.map((d) => ({
    id: d.id,
    name: d.name,
    parentId: d.parent_id,
    headWorkerId: d.head_worker_id,
    updatedAt: d.updated_at,
  }));
}

/** The signed-in person's own projects by name (`my_project_names`: id, name and client only). */
async function loadMyProjectNames(
  supabase: Client,
  organisationId: string,
): Promise<Map<string, string>> {
  const { data, error } = await supabase.rpc("my_project_names", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read your projects (${error.code})`);
  return new Map((data ?? []).map((r) => [r.id, r.name]));
}

/**
 * Site names as a person's mapping shows them: an office reads "Head office · overhead" (slice
 * 6.11), so pay there is plainly overhead rather than a client's labour cost. Only the name while
 * Clients and billing is off (12.8).
 */
async function loadSiteNames(supabase: Client, organisationId: string) {
  const [clientSites, rows] = await Promise.all([
    clientSitesOffered(supabase, organisationId),
    readAll<NamedRow & { kind: string }>("sites", (from, to) =>
      supabase
        .from("sites")
        .select("id, name, kind")
        .eq("organisation_id", organisationId)
        .order("id")
        .range(from, to),
    ),
  ]);
  return new Map(rows.map((r) => [r.id, isOffice(r.kind) ? siteLabel(r, clientSites) : r.name]));
}

interface AssignmentRow {
  worker_id: string;
  client_id: string | null;
  site_id: string | null;
  project_id: string | null;
  effective_from: string;
  effective_to: string | null;
}

/**
 * The mapping as it stands: assignments that have not ended by the end of `today`, for one
 * worker or everyone. That includes rows saved for the next shift (slice 1.6 starts site and
 * project changes tomorrow), so a change shows, and counts toward Mapped, as soon as it is saved.
 */
async function loadCurrentAssignments(
  supabase: Client,
  organisationId: string,
  today: string,
  workerId?: string,
): Promise<AssignmentRow[]> {
  return readAll<AssignmentRow>("assignments", (from, to) => {
    let query = supabase
      .from("worker_assignments")
      .select("worker_id, client_id, site_id, project_id, effective_from, effective_to")
      .eq("organisation_id", organisationId)
      .or(`effective_to.is.null,effective_to.gt.${today}`);
    if (workerId) query = query.eq("worker_id", workerId);
    return query.order("id").range(from, to);
  });
}

function unique(values: readonly (string | null)[]): string[] {
  return [...new Set(values.filter((v): v is string => v !== null))];
}

// ---------------------------------------------------------------------------
// The People list
// ---------------------------------------------------------------------------

export interface PeopleRow {
  id: string;
  staffId: string;
  firstName: string;
  lastName: string;
  name: string;
  jobTitle: string | null;
  /** Staff category (slice 12.3), a label only. */
  category: WorkerCategory | null;
  departmentId: string | null;
  departmentName: string | null;
  /** Their department and the ones above it, top first (slice 12.6). */
  departmentPath: DepartmentRef[];
  lineManagerName: string | null;
  /** The line-manager choice as the forms encode it (`w:<id>`, `m:<id>`, or empty). */
  lineManager: string;
  siteIds: string[];
  siteNames: string[];
  projectIds: string[];
  projectNames: string[];
  /** The first day of site or project changes saved for later (the next shift), if any. */
  changesFrom: string | null;
  /** What is still not set of department, site and line manager; none when fully mapped. */
  missing: MissingPlace[];
  status: Database["public"]["Enums"]["worker_status"];
  employmentType: EmploymentType;
  startDate: string;
  endDate: string | null;
  /** App access: the role of the login linked to this record, or null without one. */
  appRole: AppRole | null;
  /** The pay version in force today: read only for the roles that see pay, null otherwise. */
  payType: PayType | null;
  /** Active, invited to the worker app and not signed up yet (owner, admin and hr only). */
  invited: boolean;
  /** Answers to the own fields the list can be filtered by (slice 2.5), when they were asked for. */
  own?: Readonly<Record<string, string>>;
}

/** The filter choices' shapes live in src/lib/people-filters.ts (the browser reads them too). */
export type { FilterOption, PeopleFilterOptions };

export interface DepartmentSummary {
  id: string;
  name: string;
  /** The department it sits under, or null at the top (slice 12.6). */
  parentId: string | null;
  headWorkerId: string | null;
  headName: string | null;
  /** When it last changed, as the database keeps it. */
  updatedAt: string;
  /** Active employees in the department itself. */
  count: number;
  /** Active employees in it and in every department under it. */
  totalCount: number;
}

export interface PeopleDirectory {
  /** Employees matching the search and filters (active ones unless the status says otherwise), by name. */
  rows: PeopleRow[];
  /** Active employees in the company, before filters. */
  activeCount: number;
  /** Active employees missing a department, line manager or site, before filters. */
  unmappedCount: number;
  /** Active employees with no department, before filters. */
  noDepartmentCount: number;
  departments: DepartmentSummary[];
  /** The active employee asked for by `selectedId`, whatever the filters, or null. */
  selected: PeopleRow | null;
  filterOptions: PeopleFilterOptions;
  /** Every employee the caller can read, active and ended, before filters (server use only). */
  everyone: PeopleRow[];
}

interface WorkerListRow {
  id: string;
  staff_id: string;
  first_name: string;
  last_name: string;
  job_title: string | null;
  category: WorkerCategory | null;
  department_id: string | null;
  line_manager_worker_id: string | null;
  line_manager_membership_id: string | null;
  status: Database["public"]["Enums"]["worker_status"];
  employment_type: EmploymentType;
  start_date: string;
  end_date: string | null;
}

/** Who reads invites (owner, admin, hr: worker_invites and worker_credentials RLS). */
const INVITE_READERS: readonly ManagerRole[] = ["owner", "super_admin", "admin", "hr"];

/**
 * App access by worker id: the role of the login linked to each worker record (memberships are
 * read by every manager role). A worker login with reportees is a supervisor.
 */
async function loadAppRoles(
  supabase: Client,
  organisationId: string,
  hasReportees: (workerId: string) => boolean,
): Promise<Map<string, AppRole>> {
  const rows = await readAll<{ worker_id: string | null; role: string }>("logins", (from, to) =>
    supabase
      .from("memberships")
      .select("worker_id, role")
      .eq("organisation_id", organisationId)
      .not("worker_id", "is", null)
      .order("id")
      .range(from, to),
  );
  const roles = new Map<string, AppRole>();
  for (const row of rows) {
    if (!row.worker_id) continue;
    const role = appRoleOf(row.role, hasReportees(row.worker_id));
    if (role) roles.set(row.worker_id, role);
  }
  return roles;
}

/** Pay type in force today, by worker: no amounts are read. Only for the roles that see pay. */
async function loadPayTypes(
  supabase: Client,
  organisationId: string,
  today: string,
): Promise<Map<string, PayType>> {
  const rows = await readAll<{ worker_id: string; pay_type: PayType }>("pay types", (from, to) =>
    supabase
      .from("pay_rates")
      .select("worker_id, pay_type")
      .eq("organisation_id", organisationId)
      .lte("effective_from", today)
      .or(`effective_to.is.null,effective_to.gte.${today}`)
      .order("id")
      .range(from, to),
  );
  return new Map(rows.map((r) => [r.worker_id, r.pay_type]));
}

/** Active workers invited to the worker app who have not signed up yet (open, unexpired invite). */
async function loadInvitedIds(supabase: Client, organisationId: string): Promise<Set<string>> {
  const now = new Date().toISOString();
  const [invites, credentials] = await Promise.all([
    readAll<{ worker_id: string }>("invites", (from, to) =>
      supabase
        .from("worker_invites")
        .select("worker_id")
        .eq("organisation_id", organisationId)
        .is("used_at", null)
        .is("revoked_at", null)
        .gt("expires_at", now)
        .order("id")
        .range(from, to),
    ),
    readAll<{ worker_id: string }>("logins", (from, to) =>
      supabase
        .from("worker_credentials")
        .select("worker_id")
        .eq("organisation_id", organisationId)
        .order("id")
        .range(from, to),
    ),
  ]);
  const signedUp = new Set(credentials.map((c) => c.worker_id));
  return new Set(invites.map((i) => i.worker_id).filter((id) => !signedUp.has(id)));
}

/** A department filter value: a department id, or "none" for employees without one. */
export const NO_DEPARTMENT = "none";

/** What the directory is asked for: the list filters, the employee picked for the panel. */
export type DirectoryFilters = Partial<PeopleFilters> & { selectedId?: string };

/**
 * The employees, their department, line manager, current site and projects, and the department
 * tiles. Filters apply to `rows` only; the counts are company-wide and count active employees.
 * `role` decides the optional reads: pay type for the roles that see pay, invites for the roles
 * that send them (RLS returns nothing to anyone else anyway).
 */
export async function loadPeopleDirectory(
  supabase: Client,
  organisationId: string,
  today: string,
  filters: DirectoryFilters = {},
  access?: Access,
): Promise<PeopleDirectory> {
  const seePay = access ? canReadPay(access) : false;
  const seeInvites = access ? hasAnyPack(access, INVITE_READERS) : false;
  const [
    workers,
    departments,
    sites,
    projects,
    assignments,
    managers,
    payTypes,
    invited,
    own,
    groups,
  ] = await Promise.all([
    readAll<WorkerListRow>("employees", (from, to) =>
      supabase
        .from("workers")
        .select(
          "id, staff_id, first_name, last_name, job_title, category, department_id, line_manager_worker_id, line_manager_membership_id, status, employment_type, start_date, end_date",
        )
        .eq("organisation_id", organisationId)
        .order("id")
        .range(from, to),
    ),
    loadDepartments(supabase, organisationId),
    loadNames(supabase, "sites", organisationId),
    loadNames(supabase, "projects", organisationId),
    loadCurrentAssignments(supabase, organisationId, today),
    loadManagerUsers(supabase, organisationId),
    seePay
      ? loadPayTypes(supabase, organisationId, today)
      : Promise.resolve(new Map<string, PayType>()),
    seeInvites ? loadInvitedIds(supabase, organisationId) : Promise.resolve(new Set<string>()),
    filters.own !== undefined ? loadOwnFilters(supabase, organisationId) : Promise.resolve(null),
    // Slice 4.3a: only for the lists that filter by group. None for a role that can't read them.
    "group" in filters ? loadGroups(supabase, organisationId) : Promise.resolve([]),
  ]);
  const inGroup = new Set(
    filters.group ? await groupWorkerIds(supabase, organisationId, filters.group) : [],
  );

  const workerName = new Map(
    workers.map((w) => [w.id, fullName({ firstName: w.first_name, lastName: w.last_name })]),
  );
  const managerName = new Map(managers.map((m) => [m.membershipId, m.name]));
  const paths = departmentPaths(departments);
  const byWorker = new Map<string, AssignmentRow[]>();
  for (const a of assignments) {
    const list = byWorker.get(a.worker_id) ?? [];
    list.push(a);
    byWorker.set(a.worker_id, list);
  }
  const supervisors = new Set(
    workers.flatMap((w) =>
      w.status === "active" && w.line_manager_worker_id ? [w.line_manager_worker_id] : [],
    ),
  );
  const appRoles = await loadAppRoles(supabase, organisationId, (id) => supervisors.has(id));

  const everyone: PeopleRow[] = workers.map((w) => {
    const current = byWorker.get(w.id) ?? [];
    const siteIds = unique(current.map((a) => a.site_id));
    const projectIds = unique(current.map((a) => a.project_id));
    const later = current.map((a) => a.effective_from).filter((from) => from > today);
    const lineManagerName = w.line_manager_worker_id
      ? (workerName.get(w.line_manager_worker_id) ?? null)
      : w.line_manager_membership_id
        ? (managerName.get(w.line_manager_membership_id) ?? "Manager")
        : null;
    return {
      id: w.id,
      staffId: w.staff_id,
      firstName: w.first_name,
      lastName: w.last_name,
      name: fullName({ firstName: w.first_name, lastName: w.last_name }),
      jobTitle: w.job_title,
      category: w.category,
      departmentId: w.department_id,
      departmentName: w.department_id ? (paths.get(w.department_id)?.at(-1)?.name ?? null) : null,
      departmentPath: w.department_id ? (paths.get(w.department_id) ?? []) : [],
      lineManagerName,
      lineManager: encodeLineManager(
        w.line_manager_worker_id
          ? { kind: "worker", id: w.line_manager_worker_id }
          : w.line_manager_membership_id
            ? { kind: "membership", id: w.line_manager_membership_id }
            : null,
      ),
      siteIds,
      siteNames: siteIds.map((id) => sites.get(id) ?? "Site").sort(),
      projectIds,
      projectNames: projectIds.map((id) => projects.get(id) ?? "Project").sort(),
      changesFrom: later.sort()[0] ?? null,
      missing: missingPlaces({
        departmentId: w.department_id,
        hasLineManager: Boolean(w.line_manager_worker_id || w.line_manager_membership_id),
        siteIds,
      }),
      status: w.status,
      employmentType: w.employment_type,
      startDate: w.start_date,
      endDate: w.end_date,
      appRole: appRoles.get(w.id) ?? null,
      payType: payTypes.get(w.id) ?? null,
      invited: w.status === "active" && invited.has(w.id),
      ...(own ? { own: own.answersOf(w.id) } : {}),
      ...(filters.group && inGroup.has(w.id) ? { groups: [filters.group] } : {}),
    };
  });
  const all = everyone.filter((r) => r.status === "active");

  const counts = new Map<string, number>();
  const totals = new Map<string, number>();
  for (const row of all) {
    if (row.departmentId) counts.set(row.departmentId, (counts.get(row.departmentId) ?? 0) + 1);
    for (const d of row.departmentPath) totals.set(d.id, (totals.get(d.id) ?? 0) + 1);
  }

  const groupOptions = groups.map((g) => ({ value: g.id, label: g.name }));
  const wanted = withOfferedGroup(
    withOfferedOwnFilters(withDefaults(filters), { own: own?.options }),
    { groups: groupOptions },
  );
  const rows = everyone
    .filter((r) => matchesPeopleFilters(r, wanted))
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name, "en", { sensitivity: "base" }) ||
        a.staffId.localeCompare(b.staffId),
    );

  return {
    rows,
    activeCount: all.length,
    unmappedCount: all.filter((r) => r.missing.length > 0).length,
    noDepartmentCount: all.filter((r) => r.departmentId === null).length,
    departments: departments
      .map((d) => ({
        id: d.id,
        name: d.name,
        parentId: d.parentId,
        headWorkerId: d.headWorkerId,
        updatedAt: d.updatedAt,
        headName: d.headWorkerId ? (workerName.get(d.headWorkerId) ?? null) : null,
        count: counts.get(d.id) ?? 0,
        totalCount: totals.get(d.id) ?? 0,
      }))
      .sort((a, b) => b.totalCount - a.totalCount || a.name.localeCompare(b.name)),
    selected: filters.selectedId ? (all.find((r) => r.id === filters.selectedId) ?? null) : null,
    filterOptions: {
      ...filterOptionsFor(everyone, sites),
      payTypes: seePay,
      invited: seeInvites,
      ...(own ? { own: own.options } : {}),
      ...(groupOptions.length > 0 ? { groups: groupOptions } : {}),
    },
    everyone,
  };
}

/** Filters with every key set: the ones given, the defaults for the rest. */
export function withDefaults(filters: Partial<PeopleFilters>): PeopleFilters {
  return {
    q: filters.q ?? EMPTY_FILTERS.q,
    dept: filters.dept ?? EMPTY_FILTERS.dept,
    site: filters.site ?? EMPTY_FILTERS.site,
    manager: filters.manager ?? EMPTY_FILTERS.manager,
    category: filters.category ?? EMPTY_FILTERS.category,
    title: filters.title ?? EMPTY_FILTERS.title,
    role: filters.role ?? EMPTY_FILTERS.role,
    type: filters.type ?? EMPTY_FILTERS.type,
    status: filters.status ?? EMPTY_FILTERS.status,
    ...(filters.own ? { own: filters.own } : {}),
    ...(filters.group ? { group: filters.group } : {}),
  };
}

const byLabel = (a: FilterOption, b: FilterOption) =>
  a.label.localeCompare(b.label, "en", { sensitivity: "base" });

/**
 * The site, line-manager, job-title and category choices: the ones in use by the people the caller can
 * see (a select of every worker in the company would be unusable), by name.
 */
export function filterOptionsFor(
  people: readonly {
    siteIds: readonly string[];
    lineManager: string;
    lineManagerName: string | null;
    jobTitle: string | null;
    category: WorkerCategory | null;
  }[],
  siteNames: ReadonlyMap<string, string>,
): Pick<PeopleFilterOptions, "sites" | "lineManagers" | "jobTitles" | "categories"> {
  const sites = new Map<string, string>();
  const managers = new Map<string, string>();
  const titles = new Map<string, string>();
  const categories = new Set(people.flatMap((p) => (p.category ? [p.category] : [])));
  for (const p of people) {
    for (const id of p.siteIds) sites.set(id, siteNames.get(id) ?? "Site");
    if (p.lineManager) managers.set(p.lineManager, p.lineManagerName ?? "Manager");
    const key = normaliseTitle(p.jobTitle);
    if (key && !titles.has(key)) titles.set(key, (p.jobTitle ?? "").trim().replace(/\s+/g, " "));
  }
  return {
    sites: [...sites].map(([value, label]) => ({ value, label })).sort(byLabel),
    lineManagers: [...managers].map(([value, label]) => ({ value, label })).sort(byLabel),
    jobTitles: [...titles.values()].map((t) => ({ value: t, label: t })).sort(byLabel),
    categories: WORKER_CATEGORY_OPTIONS.filter((o) => categories.has(o.value)),
  };
}

// ---------------------------------------------------------------------------
// Mapping choices (slice 1.6)
// ---------------------------------------------------------------------------

export interface MappingTargets {
  /** Sites, labelled "Site · Client", offices first as "Head office · overhead" (slice 6.11). */
  sites: SiteOption[];
  /** Projects, labelled "Project · Client". */
  projects: Option[];
}

/** A site to map people to; an office (slice 6.11) takes no projects. */
export interface SiteOption extends Option {
  office: boolean;
}

interface SiteTargetRow {
  id: string;
  name: string;
  client_id: string | null;
  kind: string;
  status: string;
}

/**
 * The sites and projects a worker can be mapped to, by name, with their client for context.
 * Archived clients and archived sites are left out (slice 2.2), except the ones in `keep` (the
 * worker's current mapping), so saving the panel never drops a mapping silently. The company's
 * offices come first (slice 6.11).
 */
export async function loadMappingTargets(
  supabase: Client,
  organisationId: string,
  keep: readonly string[] = [],
): Promise<MappingTargets> {
  const { targets } = await loadTargetRows(supabase, organisationId, keep);
  return targets;
}

async function loadTargetRows(supabase: Client, organisationId: string, keep: readonly string[]) {
  const [clientSites, clients, sites, projects] = await Promise.all([
    clientSitesOffered(supabase, organisationId),
    readAll<{ id: string; name: string; status: string }>("clients", (from, to) =>
      supabase
        .from("clients")
        .select("id, name, status")
        .eq("organisation_id", organisationId)
        .order("id")
        .range(from, to),
    ),
    readAll<SiteTargetRow>("sites", (from, to) =>
      supabase
        .from("sites")
        .select("id, name, client_id, kind, status")
        .eq("organisation_id", organisationId)
        .order("id")
        .range(from, to),
    ),
    readAll<{ id: string; name: string; client_id: string | null }>("projects", (from, to) =>
      supabase
        .from("projects")
        .select("id, name, client_id")
        .eq("organisation_id", organisationId)
        // Slice 8.0: internal projects have no client and are never mapped.
        .not("client_id", "is", null)
        .order("id")
        .range(from, to),
    ),
  ]);
  const clientOf = new Map(clients.map((c) => [c.id, c]));
  const kept = new Set(keep);
  const open = (row: { id: string; client_id: string | null; status?: string }) =>
    kept.has(row.id) ||
    (row.status !== "archived" &&
      // Slice 12.0: only branches while Clients and billing is off.
      (row.client_id === null || clientSites) &&
      (row.client_id === null || clientOf.get(row.client_id)?.status !== "archived"));
  const byLabel = (a: Option, b: Option) =>
    a.label.localeCompare(b.label, "en", { sensitivity: "base" });
  const openSites = sites.filter(open);
  const siteOptions = openSites
    .map((row) => ({
      option: {
        value: row.id,
        label: siteLabel(
          {
            name: row.name,
            kind: row.kind,
            clientName: row.client_id ? clientOf.get(row.client_id)?.name : null,
          },
          clientSites,
        ),
        office: isOffice(row.kind),
      },
      name: row.name,
    }))
    .sort((a, b) =>
      compareSiteOptions({ ...a.option, name: a.name }, { ...b.option, name: b.name }),
    )
    .map((s) => s.option);
  const projectOptions = projects
    .filter(open)
    .map((row): Option => {
      const client = row.client_id ? clientOf.get(row.client_id)?.name : undefined;
      return { value: row.id, label: client ? `${row.name} · ${client}` : row.name };
    })
    .sort(byLabel);
  return {
    targets: { sites: siteOptions, projects: projectOptions },
    clientOf: new Map<string, string | null>([
      ...sites.map((row) => [row.id, row.client_id] as const),
      ...projects.map((row) => [row.id, row.client_id] as const),
    ]),
  };
}

/**
 * A site or project for the bulk mapping sheet (slice U.3), with its client to pair them. An
 * office (slice 6.11) has no client, so it offers no projects.
 */
export interface BulkMappingTarget {
  value: string;
  label: string;
  clientId: string | null;
  office: boolean;
}

/**
 * The open sites and projects for "Map to site and project" (slice U.3): the same list the
 * mapping panel offers (archived sites and clients left out, offices first), each with its
 * client, so the sheet offers only the chosen site's client's projects, and none for an office.
 */
export async function loadBulkMappingTargets(
  supabase: Client,
  organisationId: string,
): Promise<{ sites: BulkMappingTarget[]; projects: BulkMappingTarget[] }> {
  const { targets, clientOf } = await loadTargetRows(supabase, organisationId, []);
  return {
    sites: targets.sites.map((o) => ({
      value: o.value,
      label: o.label,
      clientId: clientOf.get(o.value) ?? null,
      office: o.office,
    })),
    projects: targets.projects.flatMap((o) => {
      const clientId = clientOf.get(o.value);
      return clientId ? [{ value: o.value, label: o.label, clientId, office: false }] : [];
    }),
  };
}

// ---------------------------------------------------------------------------
// Choices for the forms
// ---------------------------------------------------------------------------

export interface Option {
  value: string;
  label: string;
}

export interface WorkerFormOptions {
  departments: Option[];
  /** Workers (`w:<id>`) and manager-app users (`m:<id>`) in one list. */
  lineManagers: Option[];
}

/** Departments and line-manager choices. `exceptWorkerId` leaves a worker out of their own list. */
export async function loadWorkerFormOptions(
  supabase: Client,
  organisationId: string,
  exceptWorkerId?: string,
): Promise<WorkerFormOptions> {
  const [departments, workers, managers] = await Promise.all([
    loadDepartments(supabase, organisationId),
    readAll<{ id: string; staff_id: string; first_name: string; last_name: string }>(
      "employees",
      (from, to) =>
        supabase
          .from("workers")
          .select("id, staff_id, first_name, last_name")
          .eq("organisation_id", organisationId)
          .eq("status", "active")
          .order("id")
          .range(from, to),
    ),
    loadManagerUsers(supabase, organisationId),
  ]);

  const byName = (a: Option, b: Option) =>
    a.label.localeCompare(b.label, "en", { sensitivity: "base" });

  return {
    // Slice 12.6: in tree order, each with what it sits under ("Operations > Warehouse").
    departments: departmentOptions(departments),
    lineManagers: [
      ...managers.map((m) => ({
        value: encodeLineManager({ kind: "membership", id: m.membershipId }),
        label: `${m.name} · ${ROLE_LABELS[m.role]}`,
      })),
      ...workers
        .filter((w) => w.id !== exceptWorkerId)
        .map((w) => ({
          value: encodeLineManager({ kind: "worker", id: w.id }),
          label: `${fullName({ firstName: w.first_name, lastName: w.last_name })} · ${w.staff_id}`,
        })),
    ].sort(byName),
  };
}

/** Active employees as department-head choices, by name. */
export async function loadHeadOptions(supabase: Client, organisationId: string): Promise<Option[]> {
  const workers = await readAll<{
    id: string;
    staff_id: string;
    first_name: string;
    last_name: string;
  }>("employees", (from, to) =>
    supabase
      .from("workers")
      .select("id, staff_id, first_name, last_name")
      .eq("organisation_id", organisationId)
      .eq("status", "active")
      .order("id")
      .range(from, to),
  );
  return workers
    .map((w) => ({
      value: w.id,
      label: `${fullName({ firstName: w.first_name, lastName: w.last_name })} · ${w.staff_id}`,
    }))
    .sort((a, b) => a.label.localeCompare(b.label, "en", { sensitivity: "base" }));
}

// ---------------------------------------------------------------------------
// One worker's profile
// ---------------------------------------------------------------------------

export interface WorkerProfile {
  id: string;
  staffId: string;
  firstName: string;
  lastName: string;
  name: string;
  phone: string | null;
  email: string | null;
  jobTitle: string | null;
  /** Staff category (slice 12.3), a label only. */
  category: WorkerCategory | null;
  departmentId: string | null;
  departmentName: string | null;
  /** What their department sits under ("Operations > Warehouse"); null for the worker app. */
  departmentParent: string | null;
  lineManager: LineManagerRef;
  lineManagerName: string | null;
  employmentType: EmploymentType;
  startDate: string;
  endDate: string | null;
  status: Database["public"]["Enums"]["worker_status"];
  bankName: string | null;
  accountName: string | null;
  /** Last four digits only; the number itself is revealed on request. */
  bankAccountLast4: string | null;
  /** The bank's code, for details saved from slice 2.3b on (null before, and from imports). */
  bankCode: string | null;
  /** The last account name check of the details on file (slice 2.3b), or null: not checked. */
  bankCheck: { accountName: string; at: string; test: boolean } | null;
  ninOnFile: boolean;
  tin: string | null;
  taxState: string | null;
  pfaName: string | null;
  rsaPinOnFile: boolean;
  rsaPinLast4: string | null;
  nhfOptIn: boolean;
  annualRentDeclared: Kobo | null;
  nextOfKinName: string | null;
  nextOfKinPhone: string | null;
  needsPayDetails: boolean;
  supervisorClockIn: boolean;
  /** The worker's usual working days (ISO 1 to 7), or null for the company's week (slice 4.1). */
  usualWorkDays: number[] | null;
  siteNames: string[];
  projectNames: string[];
  /** What is still not set of department, site and line manager; none when fully mapped. */
  missing: MissingPlace[];
  /** Pay versions, oldest first. Empty when the caller's role sees no pay (only owner, hr, finance see it). */
  payRates: PayRateVersion[];
}

const PROFILE_COLUMNS =
  "id, staff_id, first_name, last_name, phone, email, job_title, category, department_id, line_manager_worker_id, line_manager_membership_id, employment_type, start_date, end_date, status, bank_name, account_name, bank_account_last4, bank_code, bank_checked_name, bank_checked_at, bank_checked_source, nin_enc, tin, tax_state, pfa_name, rsa_pin_enc, rsa_pin_last4, nhf_opt_in, annual_rent_declared_kobo::text, next_of_kin_name, next_of_kin_phone, needs_pay_details, supervisor_clock_in, usual_work_days" as const;

/** The columns every reader of a profile gets, a line manager included (slice 4.0). */
type SafeProfileRow = {
  id: string;
  staff_id: string;
  first_name: string;
  last_name: string;
  phone: string | null;
  email: string | null;
  job_title: string | null;
  category: WorkerCategory | null;
  department_id: string | null;
  line_manager_worker_id: string | null;
  line_manager_membership_id: string | null;
  employment_type: WorkerProfile["employmentType"];
  start_date: string;
  end_date: string | null;
  status: WorkerProfile["status"];
  supervisor_clock_in: boolean;
  usual_work_days: number[] | null;
};

/** Bank, tax, pension, rent, next of kin and pay flags: never read for a line manager. */
type SensitiveProfileColumns = {
  bank_name: string | null;
  account_name: string | null;
  bank_account_last4: string | null;
  bank_code: string | null;
  bank_checked_name: string | null;
  bank_checked_at: string | null;
  bank_checked_source: string | null;
  nin_enc: unknown;
  tin: string | null;
  tax_state: string | null;
  pfa_name: string | null;
  rsa_pin_enc: unknown;
  rsa_pin_last4: string | null;
  nhf_opt_in: boolean;
  annual_rent_declared_kobo: string | null;
  next_of_kin_name: string | null;
  next_of_kin_phone: string | null;
  needs_pay_details: boolean;
};

/**
 * A profile as read: the full row (`public.workers`, for the roles that read it), or a line
 * manager's narrow one from public.my_reportees (slice 4.0) with no sensitive columns at all and
 * the line manager's name as that read gives it.
 */
type ProfileRead =
  | { kind: "full"; row: SafeProfileRow & SensitiveProfileColumns }
  | { kind: "team"; row: SafeProfileRow; lineManagerName: string | null };

async function loadProfileRow(
  supabase: Client,
  organisationId: string,
  workerId: string,
  limited: boolean,
): Promise<ProfileRead | null> {
  if (!limited) {
    const { data, error } = await supabase
      .from("workers")
      .select(PROFILE_COLUMNS)
      .eq("organisation_id", organisationId)
      .eq("id", workerId)
      .maybeSingle();
    if (error) throw new Error(`Could not read the employee: ${error.message}`);
    return data ? { kind: "full", row: data } : null;
  }
  // A line manager reads their reportee through public.my_reportees (slice 4.0): safe columns
  // only, and no row at all for anyone who doesn't report to them.
  const member = await loadTeamMember(supabase, organisationId, workerId);
  if (!member) return null;
  return {
    kind: "team",
    lineManagerName: member.lineManagerName,
    row: {
      id: member.id,
      staff_id: member.staffId,
      first_name: member.firstName,
      last_name: member.lastName,
      phone: member.phone,
      email: member.email,
      job_title: member.jobTitle,
      category: member.category,
      department_id: member.departmentId,
      line_manager_worker_id: member.lineManagerWorkerId,
      line_manager_membership_id: member.lineManagerMembershipId,
      employment_type: member.employmentType,
      start_date: member.startDate,
      end_date: member.endDate,
      status: member.status,
      supervisor_clock_in: member.supervisorClockIn,
      usual_work_days: member.usualWorkDays,
    },
  };
}

export interface WorkerProfileOptions {
  /**
   * Who is reading. "manager" (the People screens) reads the line manager from the directory
   * and the pay history. "self" is the worker's own session in the worker app (slice 1.10): RLS
   * lets it read only its own row, so the line manager's name comes from public.my_line_manager
   * and no pay history is read (the Me screen shows none).
   */
  viewer?: "manager" | "self" | "line_manager";
  /**
   * Whether to read the pay history (owner, hr and finance: owner decision, 23 Nov 2026). Off
   * unless the caller passes it; RLS returns no pay rows to anyone else anyway.
   */
  seePay?: boolean;
}

/** One worker as the People screens show them, or null when RLS hides them or none exists. */
export async function loadWorkerProfile(
  supabase: Client,
  organisationId: string,
  workerId: string,
  today: string,
  { viewer = "manager", seePay = false }: WorkerProfileOptions = {},
): Promise<WorkerProfile | null> {
  const limited = viewer === "line_manager";
  const read = await loadProfileRow(supabase, organisationId, workerId, limited);
  if (!read) return null;
  const w = read.row;
  const x = read.kind === "full" ? read.row : null;

  // Slice 12.6: the worker app shows the worker's own department only, as it always has.
  const ownDepartment = async (): Promise<{ name: string | null; parent: string | null }> => {
    if (!w.department_id) return { name: null, parent: null };
    if (viewer !== "self") {
      const path = departmentPaths(await loadDepartments(supabase, organisationId)).get(
        w.department_id,
      );
      return { name: path?.at(-1)?.name ?? null, parent: path ? parentLabel(path) : null };
    }
    const { data } = await supabase
      .from("departments")
      .select("name")
      .eq("organisation_id", organisationId)
      .eq("id", w.department_id)
      .maybeSingle();
    return { name: data?.name ?? null, parent: null };
  };

  const [department, lineManagerName, assignments, sites, projects, payRates] = await Promise.all([
    ownDepartment(),
    viewer === "self"
      ? ownLineManagerName(supabase, organisationId)
      : read.kind === "team"
        ? Promise.resolve(read.lineManagerName ?? (w.line_manager_membership_id ? "Manager" : null))
        : lineManagerLabel(supabase, organisationId, w),
    loadCurrentAssignments(supabase, organisationId, today, workerId),
    loadNames(supabase, "sites", organisationId),
    // Slice 8.0 review L3: a worker reads only their own projects' names (my_project_names).
    viewer === "self"
      ? loadMyProjectNames(supabase, organisationId)
      : loadNames(supabase, "projects", organisationId),
    viewer === "manager" && seePay
      ? listPayRates(supabase, organisationId, workerId)
      : Promise.resolve([]),
  ]);

  const siteIds = unique(assignments.map((a) => a.site_id));
  const lineManager: LineManagerRef = w.line_manager_worker_id
    ? { kind: "worker", id: w.line_manager_worker_id }
    : w.line_manager_membership_id
      ? { kind: "membership", id: w.line_manager_membership_id }
      : null;

  return {
    id: w.id,
    staffId: w.staff_id,
    firstName: w.first_name,
    lastName: w.last_name,
    name: fullName({ firstName: w.first_name, lastName: w.last_name }),
    phone: w.phone,
    email: w.email,
    jobTitle: w.job_title,
    category: w.category,
    departmentId: w.department_id,
    departmentName: department.name,
    departmentParent: department.parent,
    lineManager,
    lineManagerName,
    employmentType: w.employment_type,
    startDate: w.start_date,
    endDate: w.end_date,
    status: w.status,
    bankName: x?.bank_name ?? null,
    accountName: x?.account_name ?? null,
    bankAccountLast4: x?.bank_account_last4 ?? null,
    bankCode: x?.bank_code ?? null,
    bankCheck:
      x?.bank_checked_name && x.bank_checked_at
        ? {
            accountName: x.bank_checked_name,
            at: x.bank_checked_at,
            test: x.bank_checked_source !== "bank",
          }
        : null,
    ninOnFile: x ? x.nin_enc !== null : false,
    tin: x?.tin ?? null,
    taxState: x?.tax_state ?? null,
    pfaName: x?.pfa_name ?? null,
    rsaPinOnFile: x ? x.rsa_pin_enc !== null : false,
    rsaPinLast4: x?.rsa_pin_last4 ?? null,
    nhfOptIn: x?.nhf_opt_in ?? false,
    annualRentDeclared: koboFromText(x?.annual_rent_declared_kobo ?? null),
    nextOfKinName: x?.next_of_kin_name ?? null,
    nextOfKinPhone: x?.next_of_kin_phone ?? null,
    needsPayDetails: x?.needs_pay_details ?? false,
    supervisorClockIn: w.supervisor_clock_in,
    usualWorkDays: w.usual_work_days,
    siteNames: siteIds.map((id) => sites.get(id) ?? "Site").sort(),
    projectNames: unique(assignments.map((a) => a.project_id))
      .map((id) => projects.get(id) ?? "Project")
      .sort(),
    missing: missingPlaces({
      departmentId: w.department_id,
      hasLineManager: lineManager !== null,
      siteIds,
    }),
    payRates,
  };
}

/**
 * The signed-in worker's own line manager by name (public.my_line_manager), or null when none
 * is set. A manager-app line manager with no profile name comes back as null too; the screen
 * still knows one is set from the worker row.
 */
async function ownLineManagerName(
  supabase: Client,
  organisationId: string,
): Promise<string | null> {
  const { data, error } = await supabase.rpc("my_line_manager", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read the line manager: ${error.code}`);
  const row = data?.[0];
  return row?.has_line_manager ? (row.name ?? null) : null;
}

async function lineManagerLabel(
  supabase: Client,
  organisationId: string,
  w: { line_manager_worker_id: string | null; line_manager_membership_id: string | null },
): Promise<string | null> {
  if (w.line_manager_worker_id) {
    const { data } = await supabase
      .from("workers")
      .select("first_name, last_name")
      .eq("organisation_id", organisationId)
      .eq("id", w.line_manager_worker_id)
      .maybeSingle();
    return data ? fullName({ firstName: data.first_name, lastName: data.last_name }) : null;
  }
  if (w.line_manager_membership_id) {
    const managers = await loadManagerUsers(supabase, organisationId);
    return managers.find((m) => m.membershipId === w.line_manager_membership_id)?.name ?? "Manager";
  }
  return null;
}
