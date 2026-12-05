import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { hasAnyPack, type Access } from "@/lib/access";
import {
  ANY_STATUS,
  isFiltered,
  matchesPeopleFilters,
  type PeopleFilters,
} from "@/lib/people-filters";
import {
  loadPeopleDirectory,
  type FilterOption,
  type PeopleFilterOptions,
} from "@/server/people/people-data";
import { loadTeamPeople, teamFilterOptions, type ScopedPerson } from "@/server/people/people-scope";
import type { Database } from "@/types/db";

/**
 * The People filters on /app/timesheets (slice TS.1, owner's plan of 5 Dec 2026): name or staff
 * ID, department, site, line manager, job title, app access, employment type (as paid, for the
 * roles that see pay) and status, from src/lib/people-filters.ts, kept in the URL next to
 * `?period=`. Status defaults to Any here: a leaver's last days still need deciding.
 *
 * They only ever narrow the days the caller may already read: public.timesheet_review_days
 * decides the days, and the people come from the caller's own reads (the directory under RLS for
 * owner, super admin, admin, hr and ops_manager; their own reportees through public.my_reportees
 * for everyone else, as the People list does). A day whose worker the caller can't read as a
 * person is left out while any filter is on, and shown when none is.
 */

type Client = SupabaseClient<Database>;

/** Timesheets show every status unless the URL asks for one. */
export const TIMESHEET_DEFAULT_STATUS = ANY_STATUS;

/** The roles that read the whole company's people (the People directory). */
const DIRECTORY_READERS = ["owner", "super_admin", "admin", "hr", "ops_manager"] as const;

export interface TimesheetFilterChoices {
  people: ScopedPerson[];
  options: PeopleFilterOptions;
  departments: FilterOption[];
}

const byLabel = (a: FilterOption, b: FilterOption) =>
  a.label.localeCompare(b.label, "en", { sensitivity: "base" });

/** The people the caller may read, with the choices the filters offer. */
export async function loadTimesheetFilterChoices(
  supabase: Client,
  organisationId: string,
  access: Access,
  today: string,
): Promise<TimesheetFilterChoices> {
  if (hasAnyPack(access, DIRECTORY_READERS)) {
    const directory = await loadPeopleDirectory(supabase, organisationId, today, {}, access);
    return {
      people: directory.everyone,
      options: directory.filterOptions,
      departments: directory.departments.map((d) => ({ value: d.id, label: d.name })).sort(byLabel),
    };
  }
  const { people } = await loadTeamPeople(supabase, organisationId);
  const departments = [
    ...new Map(
      people.flatMap((p) =>
        p.departmentId ? [[p.departmentId, p.departmentName ?? "Department"] as const] : [],
      ),
    ),
  ]
    .map(([value, label]) => ({ value, label }))
    .sort(byLabel);
  return { people, options: teamFilterOptions(people), departments };
}

/**
 * The days whose worker passes every filter (pure). With no filter on, every day is kept, so a
 * day whose worker isn't in `people` still shows.
 */
export function filterDaysByPeople<T extends { workerId: string }>(
  days: readonly T[],
  people: readonly ScopedPerson[],
  filters: PeopleFilters,
): T[] {
  if (!isFiltered(filters, TIMESHEET_DEFAULT_STATUS)) return [...days];
  const passing = new Set(people.filter((p) => matchesPeopleFilters(p, filters)).map((p) => p.id));
  return days.filter((d) => passing.has(d.workerId));
}
