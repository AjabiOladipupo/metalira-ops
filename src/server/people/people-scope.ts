import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { hasOnlyPacks, type Access } from "@/lib/access";
import { departmentPaths, pathLabel, type DepartmentRef } from "@/lib/departments";
import { encodeLineManager } from "@/lib/people";
import {
  appRoleOf,
  matchesPeopleFilters,
  type FilterablePerson,
  type PeopleFilters,
  type PeopleStatus,
} from "@/lib/people-filters";
import type { ManagerRole } from "@/lib/roles";
import type { Database } from "@/types/db";

import type { PeopleExportRow } from "./export-csv";
import { loadOwnFilters, type OwnFilters } from "./own-fields";
import {
  filterOptionsFor,
  loadDepartments,
  loadPeopleDirectory,
  type PeopleFilterOptions,
} from "./people-data";
import { loadTeamMembers, type TeamMember } from "./team";

/**
 * The people a caller may act on from the People list (slice U.1), in one shape for the filters,
 * the bulk actions and the export. Owner, admin, hr and ops_manager read `public.workers` under
 * RLS (the directory); a line manager reads only their reportees through `public.my_reportees`
 * (slice 4.0b), so filters and selections can only ever narrow that set, never widen it.
 */

type Client = SupabaseClient<Database>;

/** The roles that open the People list (src/lib/nav.ts). */
export const PEOPLE_READERS = [
  "owner",
  "super_admin",
  "admin",
  "hr",
  "ops_manager",
  "line_manager",
] as const satisfies readonly ManagerRole[];

export interface ScopedPerson extends FilterablePerson {
  id: string;
  name: string;
  departmentName: string | null;
  siteNames: string[];
  lineManagerName: string | null;
  employmentType: PeopleExportRow["employmentType"];
  startDate: string;
  endDate: string | null;
}

/** A reportee as a filterable person: app access from their login, no pay type, no invites. */
export function teamPerson(
  member: TeamMember,
  loginRole: string | null,
  hasReportees: boolean,
  departmentPath?: readonly DepartmentRef[],
): ScopedPerson {
  return {
    id: member.id,
    name: `${member.firstName} ${member.lastName}`,
    firstName: member.firstName,
    lastName: member.lastName,
    staffId: member.staffId,
    jobTitle: member.jobTitle,
    category: member.category,
    departmentId: member.departmentId,
    departmentName: member.departmentName,
    // Without a path (a department the caller can't read), their own department alone.
    departmentPath:
      departmentPath ??
      (member.departmentId
        ? [{ id: member.departmentId, name: member.departmentName ?? "Department" }]
        : []),
    siteIds: member.siteIds,
    siteNames: member.siteNames,
    lineManager: encodeLineManager(
      member.lineManagerWorkerId
        ? { kind: "worker", id: member.lineManagerWorkerId }
        : member.lineManagerMembershipId
          ? { kind: "membership", id: member.lineManagerMembershipId }
          : null,
    ),
    lineManagerName: member.lineManagerName ?? (member.lineManagerMembershipId ? "Manager" : null),
    appRole: appRoleOf(loginRole, hasReportees),
    payType: null,
    status: member.status,
    invited: false,
    employmentType: member.employmentType,
    startDate: member.startDate,
    endDate: member.endDate,
  };
}

/** The signed-in line manager's reportees, with app access read from their logins. */
export async function loadTeamPeople(
  supabase: Client,
  organisationId: string,
  /** Slice 2.5: also the company's own fields to filter by, for the People list. */
  withOwn = false,
): Promise<{ people: ScopedPerson[]; members: TeamMember[]; own: OwnFilters | null }> {
  const members = await loadTeamMembers(supabase, organisationId);
  if (members.length === 0) return { people: [], members, own: null };
  const own = withOwn ? await loadOwnFilters(supabase, organisationId) : null;
  // Slice 12.6: the filters include everything under a department, so each reportee carries the
  // names above theirs. Every manager role already reads the company's department names.
  const paths = departmentPaths(await loadDepartments(supabase, organisationId));
  const { data, error } = await supabase
    .from("memberships")
    .select("worker_id, role")
    .eq("organisation_id", organisationId)
    .in(
      "worker_id",
      members.map((m) => m.id),
    );
  if (error) throw new Error(`Could not read your team's logins: ${error.message}`);
  const loginRole = new Map((data ?? []).map((m) => [m.worker_id, m.role as string]));
  // A reportee who line-manages another reportee (within the team the caller can see).
  const leads = new Set(
    members.flatMap((m) =>
      m.status === "active" && m.lineManagerWorkerId ? [m.lineManagerWorkerId] : [],
    ),
  );
  return {
    people: members.map((m) => ({
      ...teamPerson(
        m,
        loginRole.get(m.id) ?? null,
        leads.has(m.id),
        m.departmentId ? paths.get(m.departmentId) : undefined,
      ),
      ...(own ? { own: own.answersOf(m.id) } : {}),
    })),
    members,
    own,
  };
}

/** The filter choices for a line manager's team. */
export function teamFilterOptions(
  people: readonly ScopedPerson[],
  own: OwnFilters | null = null,
): PeopleFilterOptions {
  const siteNames = new Map<string, string>();
  for (const p of people) {
    p.siteIds.forEach((id, i) => siteNames.set(id, p.siteNames[i] ?? "Site"));
  }
  return {
    ...filterOptionsFor(people, siteNames),
    payTypes: false,
    invited: false,
    ...(own ? { own: own.options } : {}),
  };
}

/** Every person the caller may read, active and ended, before filters. */
export async function loadScopedPeople(
  supabase: Client,
  organisationId: string,
  access: Access,
  today: string,
  /** The filters use one of the company's own fields (slice 2.5). */
  withOwn = false,
  /** The filters name a saved group (slice 4.3a). A line manager reads none, so it finds nobody. */
  group?: string,
): Promise<ScopedPerson[]> {
  if (hasOnlyPacks(access, ["line_manager"])) {
    return (await loadTeamPeople(supabase, organisationId, withOwn)).people;
  }
  const directory = await loadPeopleDirectory(
    supabase,
    organisationId,
    today,
    { ...(withOwn ? { own: {} } : {}), ...(group ? { group } : {}) },
    access,
  );
  return directory.everyone;
}

/** What a bulk action acts on: ticked rows, or everyone matching the list's filters. */
export type PeopleSelection =
  { kind: "ids"; ids: readonly string[] } | { kind: "filters"; filters: PeopleFilters };

/**
 * The people a selection names, within the caller's scope: ids the caller can't read (another
 * company's, or a non-reportee for a line manager) are simply not there.
 */
export function selectPeople(
  people: readonly ScopedPerson[],
  selection: PeopleSelection,
): ScopedPerson[] {
  if (selection.kind === "ids") {
    const wanted = new Set(selection.ids);
    return people.filter((p) => wanted.has(p.id));
  }
  return people.filter((p) => matchesPeopleFilters(p, selection.filters));
}

/** A scoped person as an export row (work details only). */
export function toExportRow(person: ScopedPerson): PeopleExportRow {
  const status: PeopleStatus =
    person.status === "ended" ? "ended" : person.invited ? "invited" : "active";
  return {
    name: person.name,
    staffId: person.staffId,
    jobTitle: person.jobTitle,
    // Slice 12.6: with what it sits under, as the import reads it back. Just the name at the top.
    department: person.departmentPath.length
      ? pathLabel(person.departmentPath)
      : person.departmentName,
    sites: person.siteNames,
    lineManager: person.lineManagerName,
    employmentType: person.employmentType,
    category: person.category,
    status,
    startDate: person.startDate,
    endDate: person.endDate,
  };
}
