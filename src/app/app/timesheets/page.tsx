import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { FilterBar, type DashboardFilter } from "@/components/dashboard/filter-bar";
import { PageTabs } from "@/components/dashboard/page-tabs";
import { PeopleFiltersForm } from "@/components/people-filters-form";
import { billingOff, hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { formatDate } from "@/lib/dates";
import { NONE, activeFilterCount, isFiltered, peopleFilterParams } from "@/lib/people-filters";
import { dayFilterCount, dayFilterParams } from "@/lib/timesheet-day-filters";
import { cleanLineIds } from "@/lib/timesheets/approval";
import {
  NO_SITE,
  attendanceFigures,
  attendanceSentence,
  isWaiting,
  quickRanges,
} from "@/lib/timesheets/dashboard";
import { formatMinutes, periodFor } from "@/lib/timesheets/minutes";
import { WorkWarnings } from "@/components/work-warnings";
import { workRulesOn } from "@/lib/work-rules";
import { workRuleVersions } from "@/server/payroll/work-rules";
import { timesheetWarnings } from "@/server/workforce/work-warnings";
import { DAYS_A_PART, daysToShow } from "@/lib/timesheets/shown";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadTeamMembers } from "@/server/people/team";
import { loadNotMissed, loadSiteClients } from "@/server/workforce/attendance-reasons";
import { SELFIE_READERS } from "@/server/workforce/punch-selfie-link";
import { TIMESHEET_REOPENERS } from "@/server/workforce/timesheet-approval";
import {
  TIMESHEET_DEFAULT_STATUS,
  loadTimesheetFilterChoices,
} from "@/server/workforce/timesheet-filters";
import { filterTimesheetDays, parseTimesheetFilters } from "@/server/workforce/timesheet-list";
import { loadTimesheetReview, recentPeriods } from "@/server/workforce/timesheet-review-data";
import { TIMESHEET_CORRECTORS, TIMESHEET_READERS } from "@/server/workforce/timesheets";
import { loadTimesheetSettings } from "@/server/workforce/timesheets-data";

import { canOpenPages } from "../_shell/can-open";
import { RouteGate } from "../_shell/slots";
import { AttendanceOverview, SiteAttendance } from "./_components/attendance-overview";
import { BreakForm } from "./_components/break-form";
import { DayFilterFields } from "./_components/day-filter-fields";
import { TimesheetBoard } from "./_components/timesheet-board";

export const metadata: Metadata = { title: "Timesheets" };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** "1 Dec – 22 Dec 2026", or one date. */
function rangeText(from: string, to: string): string {
  if (from === to) return formatDate(from);
  const start = formatDate(from);
  return `${from.slice(0, 4) === to.slice(0, 4) ? start.slice(0, -5) : start} – ${formatDate(to)}`;
}

/**
 * Timesheet approval (slice 4.3, prototype Timesheets.dc.html): the pay period's days, flagged
 * first, with the detail panel, Approve, Adjust hours, Reject, Reopen and "Approve N clean".
 * Opening the page refreshes the period up to today (must-do 5), then reads it through
 * public.timesheet_review_days, which decides who sees which days.
 *
 * Slice 13.10: the dashboard format on top (filter bar, cards, two charts), from the days the list
 * shows. `at` is the site a day was worked at; `site` stays the people filter, where they are mapped.
 *
 * A long list is drawn 200 days at a time (`?show=`, src/lib/timesheets/shown.ts).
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
  // Slice TS.2: dates inside the period and the day's status narrow them further, and so does the
  // site the day was worked at (slice 13.10).
  const { people: filters, day: dayFilters, at } = parseTimesheetFilters(query, review.period);
  const choices = await loadTimesheetFilterChoices(supabase, organisationId, access, review.today);
  const { inView, days } = filterTimesheetDays(
    review.days,
    { people: filters, day: dayFilters, at },
    choices.people,
  );
  const byPeople = isFiltered(filters, TIMESHEET_DEFAULT_STATUS);
  const readable = new Set(choices.people.map((p) => p.id));
  const unreadable = byPeople ? inView.filter((d) => !readable.has(d.workerId)).length : 0;
  // Every day in front of the filters belongs to someone this role can't see: nothing to count.
  const hidden = unreadable > 0 && unreadable === inView.length;

  const canCorrect = hasAnyPack(access, TIMESHEET_CORRECTORS);
  const { why, unknown } = await loadNotMissed(supabase, organisationId, access, {
    days,
    refreshed: review.refreshed,
  });
  const from = dayFilters.from || review.period.start;
  const to = dayFilters.to || review.period.end;
  const until = to < review.today ? to : review.today;
  const figures = attendanceFigures(days, { from, to: until, why, mineOnly: canCorrect });
  const range = rangeText(from, until < from ? to : until);

  // The sites are the ones the reader's own days were at, before any filter.
  const siteNames = new Map(
    review.days.flatMap((d) =>
      d.siteId ? [[d.siteId, d.siteName ?? say("{Site}")] as const] : [],
    ),
  );
  const uses = new Map<string, number>();
  for (const name of siteNames.values()) uses.set(name, (uses.get(name) ?? 0) + 1);
  const clients = await loadSiteClients(
    supabase,
    organisationId,
    [...siteNames].filter(([, name]) => (uses.get(name) ?? 0) > 1).map(([id]) => id),
  );
  const siteLabel = (key: string) => {
    if (key === NO_SITE) return say("No {site}");
    const name =
      siteNames.get(key) ??
      choices.options.sites.find((s) => s.value === key)?.label ??
      say("{A site} with no days here");
    const client = clients.get(key);
    return client ? `${name} (${client})` : name;
  };

  const table = query.table === "site" ? "site" : "days";
  const href = (change: Record<string, string | null>) => {
    const p = peopleFilterParams(filters, TIMESHEET_DEFAULT_STATUS);
    for (const [k, v] of dayFilterParams(dayFilters)) p.set(k, v);
    if (at) p.set("at", at);
    if (table === "site") p.set("table", table);
    p.set("period", review.period.start);
    for (const [k, v] of Object.entries(change)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    return `/app/timesheets?${p.toString()}`;
  };
  const filterQuery = href({ period: null }).split("?")[1] ?? "";
  const periodEnd = (start: string) => periodFor(start, settings.payCycleStartDay).end;
  const recent = recentPeriods(review.today, settings.payCycleStartDay);
  const periods = recent.includes(review.period.start) ? recent : [review.period.start, ...recent];
  const thisPeriod = periodFor(review.today, settings.payCycleStartDay);
  const quick = quickRanges(thisPeriod, review.today);
  const wholePeriod = !dayFilters.from && !dayFilters.to;
  const chosenQuick = wholePeriod ? undefined : quick.find((q) => q.from === from && q.to === to);
  const dates = wholePeriod ? review.period.start : (chosenQuick?.id ?? "custom");
  const dept = filters.dept;
  const filterBar: DashboardFilter[] = [
    {
      id: "dates",
      label: "Dates",
      value: dates,
      on: true,
      short: chosenQuick?.label ?? rangeText(from, to).replaceAll(/ \d{4}/g, ""),
      options: [
        ...(dates === "custom"
          ? [{ value: "custom", label: rangeText(from, to), href: href({}) }]
          : []),
        ...quick.map((q) => ({
          value: q.id,
          label: q.label,
          href: href({ period: thisPeriod.start, from: q.from, to: q.to }),
        })),
        ...periods.map((start) => ({
          value: start,
          label: rangeText(start, periodEnd(start)),
          href: href({ period: start, from: null, to: null }),
        })),
      ],
    },
    {
      id: "site",
      label: say("{Site}"),
      value: at,
      on: at !== "",
      options: [
        { value: "", label: say("All {sites}"), href: href({ at: null }) },
        ...[...new Set([...siteNames.keys(), ...(at && at !== NO_SITE ? [at] : [])])]
          .map((id) => ({ value: id, label: siteLabel(id), href: href({ at: id }) }))
          .sort((a, b) => a.label.localeCompare(b.label)),
        ...(at === NO_SITE || review.days.some((d) => d.siteId === null)
          ? [{ value: NO_SITE, label: siteLabel(NO_SITE), href: href({ at: NO_SITE }) }]
          : []),
      ],
    },
    {
      id: "department",
      label: "Department",
      value: dept,
      on: dept !== "",
      options: [
        { value: "", label: "All departments", href: href({ dept: null }) },
        ...choices.departments.map((d) => ({ ...d, href: href({ dept: d.value }) })),
        { value: NONE, label: "No department", href: href({ dept: NONE }) },
        ...(dept && dept !== NONE && !choices.departments.some((d) => d.value === dept)
          ? [{ value: dept, label: "Another department", href: href({}) }]
          : []),
      ],
    },
  ];
  const filtered = byPeople || at !== "" || dayFilterCount(dayFilters) > 0;
  const teamOnly = !hasAnyPack(access, ["owner", "super_admin", "admin", "hr", "ops_manager"]);
  const notes = [
    ...(teamOnly ? [{ id: "team", text: "Only the people who report to you are counted." }] : []),
    ...(unreadable > 0 && !hidden
      ? [
          {
            id: "unreadable",
            text: `Not counted: ${unreadable} ${unreadable === 1 ? "day" : "days"} of people your role can't see, so these filters can't check them.`,
          },
        ]
      : []),
  ];
  // Slice 3.5: nothing is read for a company with no working time rules.
  const rules = await workRuleVersions(supabase, organisationId);
  const checks = await timesheetWarnings(supabase, organisationId, rules, days, from, to);
  const names = new Map(days.map((d) => [d.workerId, d.workerName]));
  const recordable = new Set(
    days.filter((d) => canCorrect && d.canDecide && isWaiting(d) && !d.running).map((d) => d.id),
  );
  const show = days.length > 0 || hidden;
  // Only these rows go to the browser; every figure above and below is from every day.
  const shown = days.slice(0, daysToShow(query.show));
  return (
    <TimesheetBoard
      checks={
        <WorkWarnings
          note={
            checks.breakMinutes > 0
              ? `${formatMinutes(checks.breakMinutes)} of unpaid breaks taken off these days.`
              : undefined
          }
          rows={checks.warnings.map((w, i) => ({
            key: `${w.lineId ?? w.workerId}-${w.kind}-${w.date}-${i}`,
            name: names.get(w.workerId) ?? "",
            date: w.date,
            text: w.text,
            action:
              w.kind === "break" && w.lineId && recordable.has(w.lineId) ? (
                <BreakForm
                  lineId={w.lineId}
                  minutes={workRulesOn(rules, w.date)?.breakMinutes ?? 60}
                />
              ) : undefined,
          }))}
        />
      }
      review={{ ...review, days: shown }}
      counts={{
        days: days.length,
        toDecide: days.filter((d) => isWaiting(d) && d.canDecide).length,
        waiting: days.filter(isWaiting).length,
        pending: days.filter((d) => d.status === "pending").length,
        approved: days.filter((d) => d.status === "approved").length,
      }}
      cleanIds={canCorrect ? cleanLineIds(days) : []}
      moreHref={href({ show: String(shown.length + DAYS_A_PART) })}
      filtered={filtered}
      hidden={hidden}
      filterQuery={filterQuery}
      sentence={
        hidden
          ? "Not shown: your role can't see the people these filters need."
          : days.length > 0
            ? `${attendanceSentence(figures.total)}, ${range}.`
            : null
      }
      filterBar={
        <FilterBar
          label="Filter attendance and timesheets"
          filters={filterBar}
          clearHref={filtered ? `/app/timesheets?period=${review.period.start}` : undefined}
          more={{
            active:
              activeFilterCount(filters, TIMESHEET_DEFAULT_STATUS) -
              (filters.dept ? 1 : 0) +
              (filters.q ? 1 : 0) +
              dayFilterCount({ ...dayFilters, from: "", to: "" }),
            form: (
              <PeopleFiltersForm
                say={say}
                filters={filters}
                options={choices.options}
                departments={choices.departments}
                action="/app/timesheets"
                keep={{
                  period: review.period.start,
                  ...(at ? { at } : {}),
                  ...(table === "site" ? { table } : {}),
                }}
                search
                defaultStatus={TIMESHEET_DEFAULT_STATUS}
                label="Filter timesheet days"
                siteLabel={say("{Site} they are mapped to")}
                underBar
                extra={<DayFilterFields filters={dayFilters} period={review.period} />}
              />
            ),
          }}
        />
      }
      overview={
        show ? (
          <AttendanceOverview
            figures={figures}
            range={range}
            cleanDays={
              canCorrect
                ? cleanLineIds(days).length
                : days.filter((d) => isWaiting(d) && d.clean && !d.running).length
            }
            hidden={hidden}
            notes={notes}
            unknown={unknown}
            siteLabel={siteLabel}
            siteHref={(key) => href({ at: key, table: null })}
            say={say}
          />
        ) : null
      }
      tabs={
        days.length > 0 ? (
          <PageTabs
            label="Timesheet days"
            current={table}
            tabs={[
              { id: "days", label: "Every day", href: href({ table: null }) },
              { id: "site", label: say("By {site}"), href: href({ table: "site" }) },
            ]}
          />
        ) : null
      }
      bySite={
        table === "site" && days.length > 0 ? (
          <SiteAttendance
            figures={figures}
            siteLabel={siteLabel}
            siteHref={(key) => href({ at: key, table: null })}
            say={say}
          />
        ) : null
      }
      canCorrect={canCorrect}
      canReopen={hasAnyPack(access, TIMESHEET_REOPENERS)}
      canExport={hasAnyPack(access, TIMESHEET_READERS)}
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
