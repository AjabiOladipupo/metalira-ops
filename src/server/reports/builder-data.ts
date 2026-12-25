import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { hasAnyPack, type Access } from "@/lib/access";
import { todayIn } from "@/lib/dates";
import { departmentPaths } from "@/lib/departments";
import { EMPLOYMENT_TYPE_LABELS, WORKER_CATEGORY_LABELS, type WorkerCategory } from "@/lib/people";
import { canReadPay } from "@/lib/pay-access";
import { EMPTY_FILTERS, matchesPeopleFilters, type PeopleFilters } from "@/lib/people-filters";
import {
  buildTable,
  leaveYears,
  reportDates,
  reportSource,
  type ReportLayout,
  type ReportSourceId,
  type ReportTable,
  type ReportValue,
} from "@/lib/reports/builder";
import { STATUS_LABELS, isLeaveStatus } from "@/lib/leave/requests";
import { LINE_STATUS_TEXT } from "@/lib/timesheets/approval";
import type { Say } from "@/lib/words";
import { MutationError } from "@/server/identity/mutate";
import { GROUP_READERS, loadGroups } from "@/server/people/groups";
import { loadDepartments, loadPeopleDirectory, type PeopleRow } from "@/server/people/people-data";
import {
  DIRECTORY_READERS,
  loadTimesheetFilterChoices,
} from "@/server/workforce/timesheet-filters";
import { loadTimesheetLines } from "@/server/workforce/timesheets-data";
import type { Database } from "@/types/db";

import { claimRows, costRows, invoiceRows, payRows } from "./builder-money";

/**
 * The rows of a built report (slice 4.4a). Everything is read with the signed-in person's own
 * client, through the same readers the screens use, so row-level security decides what is in it.
 * Only the fields named here are ever copied into a row: nothing private is selected into a report.
 */

type Client = SupabaseClient<Database>;

export interface ReportViewer {
  supabase: Client;
  organisationId: string;
  access: Access;
  /** The company's date today. */
  today: string;
  say: Say;
}

type Row = Record<string, ReportValue>;

/** The most timesheet days one report reads; more asks for narrower dates. */
export const MAX_REPORT_DAYS = 60_000;

const PAGE = 1000;

function refuse(message: string): never {
  throw new MutationError("invalid", message);
}

/** A group filter never silently falls back to everybody: it names a group the person can open. */
async function assertGroup(viewer: ReportViewer, groupId: string): Promise<void> {
  const groups = hasAnyPack(viewer.access, GROUP_READERS)
    ? await loadGroups(viewer.supabase, viewer.organisationId)
    : [];
  if (!groups.some((g) => g.id === groupId)) {
    refuse(
      "This report is filtered by a saved group that was deleted or that your role can't open.",
    );
  }
}

async function loadPlaces(viewer: ReportViewer): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await viewer.supabase
      .from("sites")
      .select("id, name")
      .eq("organisation_id", viewer.organisationId)
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`Could not read places (${error.code})`);
    for (const s of data ?? []) names.set(s.id, s.name);
    if ((data ?? []).length < PAGE) return names;
  }
}

function category(value: WorkerCategory | null): string {
  return value ? WORKER_CATEGORY_LABELS[value] : "";
}

/** Places by their plain names, so every kind of report adds up by the same words. */
function personCells(person: PeopleRow, places: ReadonlyMap<string, string>): Row {
  return {
    staff_id: person.staffId,
    name: person.name,
    job_title: person.jobTitle ?? "",
    department: person.departmentPath.map((d) => d.name).join(" › "),
    branch: person.siteIds
      .map((id) => places.get(id) ?? "")
      .filter(Boolean)
      .sort()
      .join("; "),
    category: category(person.category),
  };
}

/** public.leave_request_list answers at most this many requests, silently. */
const LEAVE_CAP = 500;

type LeaveList = Database["public"]["Functions"]["leave_request_list"]["Returns"];

const DAY_MS = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * Every request touching the dates, never a cut list: a window that fills the database's cap is
 * halved (and a single day is split by status), and the copies of requests spanning two windows are
 * dropped by id. If one day of one status still fills it, the report is refused.
 */
async function leaveList(viewer: ReportViewer, status: string, from: string, to: string) {
  const found = new Map<string, LeaveList[number]>();
  const read = async (start: string, end: string, one: string): Promise<void> => {
    const { data, error } = await viewer.supabase.rpc("leave_request_list", {
      p_organisation_id: viewer.organisationId,
      p_statuses: one ? [one] : undefined,
      p_from: start,
      p_to: end,
    });
    if (error) throw new Error(`Could not load leave requests (${error.code})`);
    const rows = data ?? [];
    if (rows.length < LEAVE_CAP) {
      for (const r of rows) found.set(r.id, r);
      return;
    }
    if (start < end) {
      const middle = Math.floor((Date.parse(start) + Date.parse(end)) / 2 / DAY_MS) * DAY_MS;
      await read(start, isoDay(middle), one);
      await read(isoDay(middle + DAY_MS), end, one);
    } else if (!one) {
      for (const s of reportSource("leave")!.statuses) await read(start, end, s.value);
    } else {
      refuse("That is too many leave requests for one report. Choose a shorter time.");
    }
  };
  await read(from, to, status);
  return [...found.values()];
}

/** Balances of the chosen people, leavers included: without ids the database answers for active staff only. */
async function balanceList(viewer: ReportViewer, year: number, workerIds: readonly string[]) {
  const out: Database["public"]["Functions"]["leave_balances"]["Returns"] = [];
  for (let at = 0; at < workerIds.length; at += 500) {
    for (let start = 0; ; start += PAGE) {
      const { data, error } = await viewer.supabase
        .rpc("leave_balances", {
          p_organisation_id: viewer.organisationId,
          p_year: year,
          p_worker_ids: workerIds.slice(at, at + 500),
        })
        .order("worker_id")
        .order("leave_type_id")
        .range(start, start + PAGE - 1);
      if (error) throw new Error(`Could not load leave balances (${error.code})`);
      out.push(...(data ?? []));
      if ((data ?? []).length < PAGE) break;
    }
  }
  return out;
}

/** The company's date today, in its own time zone. */
export async function companyToday(supabase: Client, organisationId: string): Promise<string> {
  const { data, error } = await supabase
    .from("organisations")
    .select("timezone")
    .eq("id", organisationId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the company (${error.code})`);
  return todayIn(data?.timezone ?? "Africa/Lagos");
}

/** The people the report's "who" filters leave, by id. */
function chosenPeople(
  everyone: readonly PeopleRow[],
  layout: ReportLayout,
): Map<string, PeopleRow> {
  const source = reportSource(layout.source)!;
  const f = layout.filters;
  const filters: PeopleFilters = {
    ...EMPTY_FILTERS,
    dept: f.dept,
    // A day report's place is where the day was worked, filtered on the day itself.
    site: layout.source === "days" ? "" : f.site,
    title: f.title,
    category: f.category as PeopleFilters["category"],
    ...(f.group ? { group: f.group } : {}),
    status: source.peopleStatus ? f.people : "any",
  };
  return new Map(everyone.filter((p) => matchesPeopleFilters(p, filters)).map((p) => [p.id, p]));
}

/**
 * The report a layout asks for. The caller has checked that the person may build this kind of
 * report (reportSourcesFor).
 */
export async function loadReport(viewer: ReportViewer, layout: ReportLayout): Promise<ReportTable> {
  const source = reportSource(layout.source)!;
  const { supabase, organisationId, access, today } = viewer;
  const f = layout.filters;
  if (layout.columns.length === 0) refuse("Tick at least one column.");
  const dates = source.time === "period" ? reportDates(f, today) : null;
  if (source.time === "period" && !dates) {
    refuse("Choose two dates, the first one earlier, no more than a year apart.");
  }
  if (f.year && !leaveYears(today).includes(f.year)) {
    refuse("Choose one of the leave years offered.");
  }
  if (f.group) await assertGroup(viewer, f.group);
  // Invoices and costs aren't about one person, so no directory is read for them.
  if (layout.source === "invoices" || layout.source === "costs") {
    const rows =
      layout.source === "invoices"
        ? await invoiceRows(viewer, f.status, dates!)
        : await costRows(viewer, dates!);
    return buildTable(source, layout, rows);
  }

  const [directory, places] = await Promise.all([
    loadPeopleDirectory(supabase, organisationId, today, f.group ? { group: f.group } : {}, access),
    loadPlaces(viewer),
  ]);
  const people = chosenPeople(directory.everyone, layout);
  const records: Row[] = [];
  /**
   * A money row's person. A row is never dropped because its person can't be read: the totals would
   * then differ from the screen's, so the report is refused. Null: the filters leave them out.
   */
  const everyone = new Set(directory.everyone.map((p) => p.id));
  const moneyPerson = (workerId: string): Row | null => {
    if (!everyone.has(workerId)) refuse("Your role can't see everyone this report would add up.");
    const person = people.get(workerId);
    return person ? personCells(person, places) : null;
  };

  if (layout.source === "claims") {
    records.push(...(await claimRows(viewer, f.status, dates!, moneyPerson)));
  } else if (layout.source === "pay") {
    records.push(...(await payRows(viewer, dates!, moneyPerson)));
  } else if (layout.source === "people") {
    for (const p of directory.everyone) {
      if (!people.has(p.id)) continue;
      records.push({
        ...personCells(p, places),
        employment: EMPLOYMENT_TYPE_LABELS[p.employmentType],
        status: p.status === "ended" ? "Ended" : "Active",
        start_date: p.startDate ?? "",
        end_date: p.endDate ?? "",
        line_manager: p.lineManagerName ?? "",
      });
    }
    records.sort(
      (a, b) =>
        String(a.name).localeCompare(String(b.name), "en", { sensitivity: "base" }) ||
        String(a.staff_id).localeCompare(String(b.staff_id)),
    );
  } else if (layout.source === "days") {
    const lines = await loadTimesheetLines(
      supabase,
      organisationId,
      dates!.from,
      dates!.to,
      MAX_REPORT_DAYS + PAGE,
    );
    if (lines.length > MAX_REPORT_DAYS) {
      refuse("That is too many days for one report. Choose a shorter time.");
    }
    for (const line of lines) {
      const person = people.get(line.workerId);
      if (!person) continue;
      if (f.status && line.status !== f.status) continue;
      if (f.site && (f.site === "none" ? line.siteId !== null : line.siteId !== f.site)) continue;
      records.push({
        ...personCells(person, places),
        branch: line.siteId ? (places.get(line.siteId) ?? viewer.say("Another {site}")) : "",
        date: line.workDate,
        month: line.workDate.slice(0, 7),
        day_status: LINE_STATUS_TEXT[line.status],
        late_days: line.exceptions.includes("late") ? 1 : 0,
        late_minutes: line.lateMinutes,
        early_minutes: line.earlyMinutes,
        worked_minutes: line.workedMinutes,
        overtime_minutes: line.otMinutes,
        no_shows: line.exceptions.includes("no_show") ? 1 : 0,
      });
    }
  } else if (layout.source === "leave") {
    for (const r of await leaveList(viewer, f.status, dates!.from, dates!.to)) {
      const person = people.get(r.worker_id);
      if (!person || r.end_date < dates!.from || r.start_date > dates!.to) continue;
      records.push({
        ...personCells(person, places),
        leave_type: r.leave_type_name,
        from: r.start_date,
        to: r.end_date,
        days: r.days,
        leave_status: isLeaveStatus(r.status) ? STATUS_LABELS[r.status] : "",
      });
    }
  } else if (layout.source === "balances") {
    const year = Number(f.year || today.slice(0, 4));
    const [balances, types] = await Promise.all([
      balanceList(viewer, year, [...people.keys()]),
      supabase
        .from("leave_types")
        .select("id, name")
        .eq("organisation_id", organisationId)
        .limit(PAGE),
    ]);
    if (types.error) throw new Error(`Could not read leave types (${types.error.code})`);
    const typeNames = new Map(types.data.map((t) => [t.id, t.name]));
    for (const b of balances) {
      const person = people.get(b.worker_id);
      if (!person) continue;
      records.push({
        ...personCells(person, places),
        leave_type: typeNames.get(b.leave_type_id) ?? "Leave",
        entitled: b.granted + b.carried + b.adjusted,
        taken: b.taken,
        waiting: b.pending,
        left: b.available,
      });
    }
    records.sort(
      (a, b) =>
        String(a.name).localeCompare(String(b.name), "en", { sensitivity: "base" }) ||
        String(a.leave_type).localeCompare(String(b.leave_type)),
    );
  }
  if (["days", "leave", "claims", "pay"].includes(layout.source)) {
    const key = layout.source === "leave" ? "from" : layout.source === "pay" ? "month" : "date";
    records.sort(
      (a, b) =>
        String(a[key]).localeCompare(String(b[key])) ||
        String(a.name).localeCompare(String(b.name), "en", { sensitivity: "base" }),
    );
  }

  return buildTable(source, layout, records);
}

/**
 * What the filters offer. Places, departments, job titles and categories follow the Timesheets
 * screen's own lists: the whole company for those who read the People directory, their own team for
 * anyone else (Finance). Every place is offered to the former, as a day may be worked anywhere.
 */
export async function loadReportChoices(viewer: ReportViewer, sourceId: ReportSourceId) {
  const { supabase, organisationId, access, today } = viewer;
  const [choices, places, groups] = await Promise.all([
    loadTimesheetFilterChoices(supabase, organisationId, access, today),
    loadPlaces(viewer),
    hasAnyPack(access, GROUP_READERS) ? loadGroups(supabase, organisationId) : Promise.resolve([]),
  ]);
  const byLabel = (a: { label: string }, b: { label: string }) =>
    a.label.localeCompare(b.label, "en", { sensitivity: "base" });
  // Claims and pay follow their own screens: whoever sees pay sees everybody's there (Finance too).
  const money = (sourceId === "claims" || sourceId === "pay") && canReadPay(access);
  const wholeCompany = money || hasAnyPack(access, DIRECTORY_READERS);
  if (money && !hasAnyPack(access, DIRECTORY_READERS)) {
    const [directory, departments] = await Promise.all([
      loadPeopleDirectory(supabase, organisationId, today, {}, access),
      loadDepartments(supabase, organisationId),
    ]);
    const paths = departmentPaths(departments);
    return {
      sites: [...places].map(([value, label]) => ({ value, label })).sort(byLabel),
      departments: departments
        .map((d) => ({
          value: d.id,
          label: (paths.get(d.id) ?? []).map((p) => p.name).join(" › "),
        }))
        .sort(byLabel),
      jobTitles: directory.filterOptions.jobTitles,
      categories: directory.filterOptions.categories,
      groups: groups.map((g) => ({ value: g.id, label: g.name })),
    };
  }
  return {
    sites: wholeCompany
      ? [...places].map(([value, label]) => ({ value, label })).sort(byLabel)
      : choices.options.sites,
    departments: choices.departments,
    jobTitles: choices.options.jobTitles,
    categories: choices.options.categories,
    groups: groups.map((g) => ({ value: g.id, label: g.name })),
  };
}
