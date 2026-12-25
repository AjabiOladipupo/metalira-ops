import { isInDepartment, type DepartmentRef } from "@/lib/departments";
import {
  matchesPeopleSearch,
  WORKER_CATEGORIES,
  type PayType,
  type WorkerCategory,
} from "@/lib/people";

/**
 * People list filters (slice U.1): pure and browser-safe. The filters live in the URL next to
 * the search, the page size and the page, so a filtered list is a shareable link:
 *
 *   q        name or staff ID (the existing search)
 *   dept     department id (the people in it and in every department under it), or "none"
 *   site     site id (where the person is mapped now, or from the next shift), or "none"
 *   manager  line manager as the forms encode it (`w:<worker>` or `m:<membership>`), or "none"
 *   title    job title (exact, ignoring case and spaces), or "none"
 *   category staff category (slice 12.3, a label only), or "none"
 *   role     app access: owner, admin, hr, finance, ops_manager, line_manager, supervisor, worker
 *   type     employment type as paid: monthly, daily or hourly (the pay version in force today)
 *   status   active (the default), ended or invited (active, invited, not signed in yet); "any"
 *            leaves status out (the default on Timesheets, slice TS.1: a leaver's last days
 *            still need deciding)
 *   group    a saved group (slice 4.3a). The People list only
 *   own_<id> one of the company's own fields (slice 2.5, up to 5): the answer, or "none". The People
 *            list only
 *
 * Filters combine with AND. They only ever narrow the rows the caller may read: a line manager
 * filters their own reportees, never the company.
 */

export const PEOPLE_STATUSES = ["active", "ended", "invited"] as const;
export type PeopleStatus = (typeof PEOPLE_STATUSES)[number];

export const PEOPLE_STATUS_LABELS: Record<PeopleStatus, string> = {
  active: "Active",
  ended: "Ended",
  invited: "Invited",
};

/** App access, a separate thing from the job title. `supervisor` is a worker login with reportees. */
export const APP_ROLES = [
  "owner",
  "admin",
  "hr",
  "finance",
  "ops_manager",
  "line_manager",
  "supervisor",
  "worker",
] as const;
export type AppRole = (typeof APP_ROLES)[number];

export const APP_ROLE_LABELS: Record<AppRole, string> = {
  owner: "Owner",
  admin: "Admin",
  hr: "HR",
  finance: "Finance",
  ops_manager: "Operations manager",
  line_manager: "Line manager",
  supervisor: "Supervisor",
  worker: "Worker",
};

export const PAY_TYPES = ["monthly", "daily", "hourly"] as const satisfies readonly PayType[];

/** A filter choice: a value and its label. */
export interface FilterOption {
  value: string;
  label: string;
}

/** The choices the filters offer, from the employees the caller can see. */
export interface PeopleFilterOptions {
  /** Saved groups (slice 4.3a), for the People list; none until the company makes one. */
  groups?: FilterOption[];
  sites: FilterOption[];
  lineManagers: FilterOption[];
  jobTitles: FilterOption[];
  /** Staff categories in use (slice 12.3). Empty: nobody has one, so the filter isn't offered. */
  categories: FilterOption[];
  /** Whether the employment type (as paid) filter applies: the roles that see pay. */
  payTypes: boolean;
  /** Whether "Invited" applies: the roles that read worker invites. */
  invited: boolean;
  /** The company's own fields the caller may filter by, with the answers in use (slice 2.5). */
  own?: OwnFilter[];
}

export interface OwnFilter {
  fieldId: string;
  label: string;
  options: FilterOption[];
}

/** The value that matches people with nothing set (no department, site, line manager or title). */
export const NONE = "none";

export interface PeopleFilters {
  q: string;
  dept: string;
  site: string;
  manager: string;
  title: string;
  category: WorkerCategory | typeof NONE | "";
  role: AppRole | "";
  type: PayType | "";
  status: PeopleStatusFilter;
  /** Own field to answer (slice 2.5). Only the People list has it; elsewhere it is left out. */
  own?: Readonly<Record<string, string>>;
  /** A saved group's id (slice 4.3a). Only the People list has it; elsewhere it is left out. */
  group?: string;
}

/** A status filter: one status, or "any" (no status filter). */
export type PeopleStatusFilter = PeopleStatus | "any";

export const ANY_STATUS = "any" as const;

export const DEFAULT_STATUS: PeopleStatus = "active";

export const EMPTY_FILTERS: PeopleFilters = {
  q: "",
  dept: "",
  site: "",
  manager: "",
  title: "",
  category: "",
  role: "",
  type: "",
  status: DEFAULT_STATUS,
};

type RawParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

function oneOf<T extends string>(value: string, options: readonly T[]): T | "" {
  return (options as readonly string[]).includes(value) ? (value as T) : "";
}

/** An id-like value: a uuid, or `none`. Anything else is dropped. */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function idOrNone(value: string): string {
  return value === NONE || ID.test(value) ? value : "";
}

function managerValue(value: string): string {
  if (value === NONE) return value;
  const match = /^([wm]):(.+)$/.exec(value);
  return match && ID.test(match[2]!) ? value : "";
}

/** Collapses spaces so "Security  guard " and "security guard" are one title. */
export function normaliseTitle(title: string | null | undefined): string {
  return (title ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

/** The filters in a URL's search params. Unknown or malformed values are ignored. */
export function parsePeopleFilters(
  params: RawParams,
  defaultStatus: PeopleStatusFilter = DEFAULT_STATUS,
): PeopleFilters {
  const title = first(params.title).replace(/\s+/g, " ").slice(0, 120);
  return {
    q: first(params.q).slice(0, 100),
    dept: idOrNone(first(params.dept)),
    site: idOrNone(first(params.site)),
    manager: managerValue(first(params.manager)),
    title,
    category: oneOf(first(params.category), [...WORKER_CATEGORIES, NONE]),
    role: oneOf(first(params.role), APP_ROLES),
    type: oneOf(first(params.type), PAY_TYPES),
    status: oneOf(first(params.status), [...PEOPLE_STATUSES, ANY_STATUS]) || defaultStatus,
  };
}

const OWN = "own_";

/** The name of an own field's filter in the URL and the form. */
export function ownFilterName(fieldId: string): string {
  return `${OWN}${fieldId}`;
}

/** The own-field filters in a URL's search params (slice 2.5), at most 5, for the People list. */
export function parseOwnFilters(params: RawParams): Record<string, string> {
  const own: Record<string, string> = {};
  for (const [name, raw] of Object.entries(params)) {
    const id = name.startsWith(OWN) ? name.slice(OWN.length).toLowerCase() : "";
    const value = first(raw).slice(0, 200);
    if (value && ID.test(id) && Object.keys(own).length < 5) own[id] = value;
  }
  return own;
}

/** The saved group in a URL's search params (slice 4.3a), for the People list. */
export function parseGroupFilter(params: RawParams): string | undefined {
  const value = first(params.group);
  return ID.test(value) ? value.toLowerCase() : undefined;
}

/** The filters without a group the viewer isn't offered, as `withOfferedOwnFilters` below. */
export function withOfferedGroup<F extends Pick<PeopleFilters, "group">>(
  filters: F,
  options: Pick<PeopleFilterOptions, "groups">,
): F {
  if (!filters.group || options.groups?.some((g) => g.value === filters.group)) return filters;
  return { ...filters, group: undefined };
}

/**
 * The filters without any own field the viewer isn't offered (slice 2.5): a shared link that filters
 * by an HR-only field does nothing for somebody who can't read it, as if the field didn't exist. A
 * bulk action is stricter: one that still names such a field finds nobody.
 */
export function withOfferedOwnFilters<F extends Pick<PeopleFilters, "own">>(
  filters: F,
  options: Pick<PeopleFilterOptions, "own">,
): F {
  if (filters.own === undefined) return filters;
  const offered = new Set(options.own?.map((o) => o.fieldId));
  return {
    ...filters,
    own: Object.fromEntries(Object.entries(filters.own).filter(([id]) => offered.has(id))),
  };
}

/** The filters as search params, in a fixed order, leaving out blanks and the default status. */
export function peopleFilterParams(
  filters: PeopleFilters,
  defaultStatus: PeopleStatusFilter = DEFAULT_STATUS,
): URLSearchParams {
  const search = new URLSearchParams();
  if (filters.q) search.set("q", filters.q);
  if (filters.dept) search.set("dept", filters.dept);
  if (filters.site) search.set("site", filters.site);
  if (filters.manager) search.set("manager", filters.manager);
  if (filters.title) search.set("title", filters.title);
  if (filters.category) search.set("category", filters.category);
  if (filters.role) search.set("role", filters.role);
  if (filters.type) search.set("type", filters.type);
  if (filters.group) search.set("group", filters.group);
  if (filters.status !== defaultStatus) search.set("status", filters.status);
  for (const [id, value] of Object.entries(filters.own ?? {})) {
    if (value) search.set(ownFilterName(id), value);
  }
  return search;
}

/** How many filters (search excluded) differ from the defaults. */
export function activeFilterCount(
  filters: PeopleFilters,
  defaultStatus: PeopleStatusFilter = DEFAULT_STATUS,
): number {
  return (
    [
      filters.dept,
      filters.site,
      filters.manager,
      filters.title,
      filters.category,
      filters.role,
      filters.type,
      filters.group,
      ...Object.values(filters.own ?? {}),
    ].filter(Boolean).length + (filters.status !== defaultStatus ? 1 : 0)
  );
}

/** True when the search or any filter narrows the list. */
export function isFiltered(
  filters: PeopleFilters,
  defaultStatus: PeopleStatusFilter = DEFAULT_STATUS,
): boolean {
  return Boolean(filters.q) || activeFilterCount(filters, defaultStatus) > 0;
}

/** What a filter looks at, for one person. */
export interface FilterablePerson {
  firstName: string;
  lastName: string;
  staffId: string;
  departmentId: string | null;
  /** Their department and the ones above it, top first (slice 12.6). Empty with no department. */
  departmentPath: readonly DepartmentRef[];
  siteIds: readonly string[];
  /** Encoded as the forms do (`w:<id>`, `m:<id>`), or "" for none. */
  lineManager: string;
  jobTitle: string | null;
  /** Staff category (slice 12.3), or null when not set. */
  category: WorkerCategory | null;
  /** App access, or null without a login. */
  appRole: AppRole | null;
  /** The pay version in force today, or null when unknown to the caller or not set. */
  payType: PayType | null;
  status: "active" | "ended";
  /** Active, invited to the worker app and not signed up yet. */
  invited: boolean;
  /** Answers to the own fields the caller may filter by, "" when there is none (slice 2.5). */
  own?: Readonly<Record<string, string>>;
  /** The saved group asked for, when they are in it (slice 4.3a). */
  groups?: readonly string[];
}

/** Does this person pass every filter? */
export function matchesPeopleFilters(person: FilterablePerson, filters: PeopleFilters): boolean {
  if (!matchesPeopleSearch(person, filters.q)) return false;

  if (filters.status === "ended" && person.status !== "ended") return false;
  if (filters.status === "active" && person.status !== "active") return false;
  if (filters.status === "invited" && !(person.status === "active" && person.invited)) return false;

  if (filters.dept) {
    if (
      filters.dept === NONE
        ? person.departmentId !== null
        : !isInDepartment(person.departmentPath, filters.dept)
    )
      return false;
  }
  if (filters.site) {
    if (filters.site === NONE ? person.siteIds.length > 0 : !person.siteIds.includes(filters.site))
      return false;
  }
  if (filters.manager) {
    if (
      filters.manager === NONE ? person.lineManager !== "" : person.lineManager !== filters.manager
    )
      return false;
  }
  if (filters.title) {
    const title = normaliseTitle(person.jobTitle);
    if (filters.title === NONE ? title !== "" : title !== normaliseTitle(filters.title))
      return false;
  }
  if (filters.category && (person.category ?? NONE) !== filters.category) return false;
  if (filters.role && person.appRole !== filters.role) return false;
  if (filters.type && person.payType !== filters.type) return false;
  // Unread or removed, a group matches nobody, so a bulk change is never wider than shown.
  if (filters.group && !person.groups?.includes(filters.group)) return false;
  for (const [id, wanted] of Object.entries(filters.own ?? {})) {
    // A field the caller can't filter by matches nobody, so a bulk change is never wider than shown.
    const answer = person.own?.[id];
    if (answer === undefined || (wanted === NONE ? answer !== "" : answer !== wanted)) return false;
  }
  return true;
}

/**
 * App access for a person on the worker list: the role of the login linked to their record, with
 * a worker login that has reportees shown as a supervisor (slice 4.7b). Null without a login.
 */
export function appRoleOf(
  membershipRole: string | null | undefined,
  hasReportees: boolean,
): AppRole | null {
  if (!membershipRole) return null;
  if (membershipRole === "worker") return hasReportees ? "supervisor" : "worker";
  return oneOf(membershipRole, APP_ROLES) || null;
}
