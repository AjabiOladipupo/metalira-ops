import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { PeopleFiltersForm } from "@/components/people-filters-form";
import { billingOff, hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { isFiltered, parsePeopleFilters, peopleFilterParams } from "@/lib/people-filters";
import {
  dayFilterCount,
  dayFilterParams,
  filterDaysByDay,
  parseDayFilters,
} from "@/lib/timesheet-day-filters";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadTeamMembers } from "@/server/people/team";
import { SELFIE_READERS } from "@/server/workforce/punch-selfie-link";
import { TIMESHEET_REOPENERS } from "@/server/workforce/timesheet-approval";
import {
  TIMESHEET_DEFAULT_STATUS,
  filterDaysByPeople,
  loadTimesheetFilterChoices,
} from "@/server/workforce/timesheet-filters";
import { loadTimesheetReview, recentPeriods } from "@/server/workforce/timesheet-review-data";
import { TIMESHEET_CORRECTORS, TIMESHEET_READERS } from "@/server/workforce/timesheets";
import { loadTimesheetSettings } from "@/server/workforce/timesheets-data";

import { canOpenPages } from "../_shell/can-open";
import { RouteGate } from "../_shell/slots";
import { DayFilterFields } from "./_components/day-filter-fields";
import { TimesheetBoard } from "./_components/timesheet-board";

export const metadata: Metadata = { title: "Timesheets" };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Timesheet approval (slice 4.3, prototype Timesheets.dc.html): the pay period's days, flagged
 * first, with the detail panel, Approve, Adjust hours, Reject, Reopen and "Approve N clean".
 * Opening the page refreshes the period up to today (must-do 5), then reads it through
 * public.timesheet_review_days, which decides who sees which days.
 */
async function TimesheetsPage({
  searchParams,
}: {
  searchParams: PageProps<"/app/timesheets">["searchParams"];
}) {
  const say = await pageSay();
  const query = await searchParams;
  const raw = typeof query.period === "string" ? query.period : undefined;
  const period = raw && ISO_DATE.test(raw) ? raw : undefined;
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const supabase = await createServerSupabase();
  // Slice U.5: finance opens timesheets only as someone's line manager, and then sees their
  // reportees' days only (public.timesheet_review_days).
  const reader =
    hasAnyPack(access, TIMESHEET_READERS) ||
    (hasAnyPack(access, ["finance"]) &&
      (await loadTeamMembers(supabase, organisationId)).length > 0);
  if (!reader) redirect(NO_ACCESS_PATH);
  const [review, settings] = await Promise.all([
    loadTimesheetReview(supabase, organisationId, period),
    loadTimesheetSettings(supabase, organisationId),
  ]);
  // Slice TS.1: the People filters narrow the days the caller already reads, never widen them.
  const filters = parsePeopleFilters(query, TIMESHEET_DEFAULT_STATUS);
  const choices = await loadTimesheetFilterChoices(supabase, organisationId, access, review.today);
  // Slice TS.2: dates inside the period and the day's status narrow them further.
  const dayFilters = parseDayFilters(query, review.period);
  const days = filterDaysByDay(
    filterDaysByPeople(review.days, choices.people, filters),
    dayFilters,
  );
  const params = peopleFilterParams(filters, TIMESHEET_DEFAULT_STATUS);
  for (const [k, v] of dayFilterParams(dayFilters)) params.set(k, v);
  const filterQuery = params.toString();
  return (
    <TimesheetBoard
      review={{ ...review, days }}
      filtered={isFiltered(filters, TIMESHEET_DEFAULT_STATUS) || dayFilterCount(dayFilters) > 0}
      filterQuery={filterQuery}
      filtersForm={
        <PeopleFiltersForm
          say={say}
          filters={filters}
          options={choices.options}
          departments={choices.departments}
          action="/app/timesheets"
          keep={{ period: review.period.start }}
          search
          defaultStatus={TIMESHEET_DEFAULT_STATUS}
          label="Filter timesheet days"
          extra={<DayFilterFields filters={dayFilters} period={review.period} />}
          extraActive={dayFilterCount(dayFilters)}
        />
      }
      periods={recentPeriods(review.today, settings.payCycleStartDay)}
      canCorrect={hasAnyPack(access, TIMESHEET_CORRECTORS)}
      canReopen={hasAnyPack(access, TIMESHEET_REOPENERS)}
      canSeeSelfie={hasAnyPack(access, SELFIE_READERS)}
      billing={!billingOff(access)}
      canOpenRoster={(await canOpenPages("/app/roster"))["/app/roster"]}
    />
  );
}

export default function Page({
  searchParams,
}: {
  searchParams: PageProps<"/app/timesheets">["searchParams"];
}) {
  return (
    <RouteGate href="/app/timesheets">
      <TimesheetsPage searchParams={searchParams} />
    </RouteGate>
  );
}
