import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Access } from "@/lib/access";
import { isFiltered, parsePeopleFilters, type PeopleFilters } from "@/lib/people-filters";
import { filterDaysByDay, parseDayFilters, type DayFilters } from "@/lib/timesheet-day-filters";
import { NO_SITE } from "@/lib/timesheets/dashboard";
import type { Database } from "@/types/db";

import {
  TIMESHEET_DEFAULT_STATUS,
  filterDaysByPeople,
  loadTimesheetFilterChoices,
  type TimesheetFilterChoices,
} from "./timesheet-filters";
import type { ReviewDay } from "./timesheet-review-data";

/**
 * Which of a period's days the Timesheets list holds for the filters in its URL. The page and "Export
 * all" ask the same question here, so the file is the list. Filters only ever narrow the days the
 * caller's own read gave them.
 */

const SITE_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type Query = Record<string, string | string[] | undefined>;

export interface TimesheetListFilters {
  people: PeopleFilters;
  day: DayFilters;
  /** The site a day was worked at, NO_SITE, or "" for any (slice 13.10). */
  at: string;
}

export function parseTimesheetFilters(
  query: Query,
  period: { start: string; end: string },
): TimesheetListFilters {
  const at = typeof query.at === "string" ? query.at : "";
  return {
    people: parsePeopleFilters(query, TIMESHEET_DEFAULT_STATUS),
    day: parseDayFilters(query, period),
    at: at === NO_SITE || SITE_ID.test(at) ? at : "",
  };
}

/** `inView` before the People filters, `days` after them. */
export function filterTimesheetDays(
  all: readonly ReviewDay[],
  filters: TimesheetListFilters,
  people: TimesheetFilterChoices["people"],
): { inView: ReviewDay[]; days: ReviewDay[] } {
  const inView = filterDaysByDay(all, filters.day).filter(
    (d) => !filters.at || (d.siteId ?? NO_SITE) === filters.at,
  );
  return { inView, days: filterDaysByPeople(inView, people, filters.people) };
}

/** The list's days for a URL's filters; reads the people only when a filter needs them. */
export async function daysOnTheList(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  access: Access,
  all: readonly ReviewDay[],
  options: { query: Query; period: { start: string; end: string }; today: string },
): Promise<ReviewDay[]> {
  const filters = parseTimesheetFilters(options.query, options.period);
  const people = isFiltered(filters.people, TIMESHEET_DEFAULT_STATUS)
    ? (await loadTimesheetFilterChoices(supabase, organisationId, access, options.today)).people
    : [];
  return filterTimesheetDays(all, filters, people).days;
}
