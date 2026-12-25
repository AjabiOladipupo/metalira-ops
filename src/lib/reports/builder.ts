/**
 * "Build your own report" (slice 4.4a, docs/PHASE_12_WAVE_4.md): the kinds of report, their columns,
 * the layout kept in the URL and in a saved report, and adding rows up. Pure and browser-safe.
 *
 * The columns listed here are the only ones a report can ever hold. There is no column for an ID,
 * bank, pension or tax number, a phone number, email, address, next of kin, birth date, health plan
 * detail, leave reason, note or any other private field, and there must never be one
 * (tests/unit/reports/builder.test.ts). The company's own fields are left out for the same reason.
 *
 * Money (slice 4.4b) is a column of kind "money" holding integer kobo (`bigint`). The money kinds
 * (claims, costs, invoices, pay) show figures as their own screens do; their loaders are in
 * src/server/reports/builder-money.ts. A migration adds a new kind's id (and any new filter) to
 * what `saved_reports` accepts.
 */

import { EXPENSE_STATUS_TEXT } from "@/lib/expenses";

export type ReportValue = string | number | bigint;

/** "count" and "money" columns add up; "text" and "date" columns are what rows are grouped by. */
export type ColumnKind = "text" | "date" | "count" | "money";

export interface ReportColumn {
  id: string;
  /** May hold the company's words in braces ("{Site}"): run it through say(). */
  label: string;
  kind: ColumnKind;
  /** In every report of its kind, so adding up never mixes what it tells apart. */
  always?: true;
}

export const REPORT_SOURCE_IDS = [
  "people",
  "days",
  "leave",
  "balances",
  "claims",
  "costs",
  "invoices",
  "pay",
] as const;
export type ReportSourceId = (typeof REPORT_SOURCE_IDS)[number];

export interface ReportSource {
  id: ReportSourceId;
  label: string;
  /** One line saying what a row is. */
  about: string;
  /** The page whose readers may build this report: what they see there, they see here. */
  page: string;
  /** What one row is, for the count column of an added-up report. */
  unit: string;
  columns: readonly ReportColumn[];
  /** The columns ticked on a new report. */
  starts: readonly string[];
  /** False where a row isn't about one person: no person columns or person filters. */
  person?: false;
  /** Filtered by dates, by a leave year, or neither. */
  time: "period" | "year" | "none";
  /** "Who": active, ended or everybody. Sources of dated records always take everybody. */
  peopleStatus: boolean;
  /** The record's own statuses to filter by. */
  statuses: readonly { value: string; label: string }[];
}

const text = (id: string, label: string): ReportColumn => ({ id, label, kind: "text" });
const date = (id: string, label: string): ReportColumn => ({ id, label, kind: "date" });
const count = (id: string, label: string): ReportColumn => ({ id, label, kind: "count" });

const money = (id: string, label: string): ReportColumn => ({ id, label, kind: "money" });

const PERSON: readonly ReportColumn[] = [
  text("staff_id", "Staff ID"),
  text("name", "Name"),
  text("job_title", "Job title"),
  text("department", "Department"),
  text("branch", "{Site}"),
  text("category", "Category"),
];

export const REPORT_SOURCES: readonly ReportSource[] = [
  {
    id: "people",
    label: "{Employees}",
    about: "One row for each person.",
    page: "/app/people",
    unit: "{Employees}",
    columns: [
      ...PERSON,
      text("employment", "Employment type"),
      text("status", "Status"),
      date("start_date", "Start date"),
      date("end_date", "End date"),
      text("line_manager", "Line manager"),
    ],
    starts: ["staff_id", "name", "job_title", "department", "branch"],
    time: "none",
    peopleStatus: true,
    statuses: [],
  },
  {
    id: "days",
    label: "Hours and lateness",
    about: "One row for each timesheet day. {Site} is where the day was worked.",
    page: "/app/timesheets",
    unit: "Days",
    columns: [
      date("date", "Date"),
      text("month", "Month"),
      ...PERSON,
      text("day_status", "Day status"),
      count("late_days", "Late days"),
      count("late_minutes", "Minutes late"),
      count("early_minutes", "Minutes left early"),
      count("worked_minutes", "Minutes worked"),
      count("overtime_minutes", "Overtime minutes"),
      count("no_shows", "No-shows"),
    ],
    starts: ["date", "name", "branch", "worked_minutes", "late_minutes"],
    time: "period",
    peopleStatus: false,
    statuses: [
      { value: "pending", label: "Needs decision" },
      { value: "approved", label: "Approved" },
      { value: "rejected", label: "Rejected" },
      { value: "disputed", label: "Disputed" },
    ],
  },
  {
    id: "leave",
    label: "Leave requests",
    about:
      "One row for each request that touches the dates. A request that starts or ends outside them is counted in full.",
    page: "/app/leave",
    unit: "Requests",
    columns: [
      ...PERSON,
      text("leave_type", "Leave type"),
      date("from", "From"),
      date("to", "To"),
      count("days", "Days"),
      text("leave_status", "Status"),
    ],
    starts: ["name", "leave_type", "from", "to", "days", "leave_status"],
    time: "period",
    peopleStatus: false,
    statuses: [
      { value: "pending_line_manager", label: "With line manager" },
      { value: "pending_hr", label: "With HR" },
      { value: "approved", label: "Approved" },
      { value: "declined", label: "Declined" },
      { value: "cancelled", label: "Cancelled" },
    ],
  },
  {
    id: "balances",
    label: "Leave left",
    about: "One row for each person and leave type in the year.",
    page: "/app/leave/balances",
    unit: "Balances",
    columns: [
      ...PERSON,
      text("leave_type", "Leave type"),
      count("entitled", "Days given"),
      count("taken", "Days taken"),
      count("waiting", "Days waiting"),
      count("left", "Days left"),
    ],
    starts: ["name", "leave_type", "entitled", "taken", "left"],
    time: "year",
    peopleStatus: true,
    statuses: [],
  },
  {
    id: "claims",
    label: "Expense claims",
    about: "One row for each claim, by the date the money was spent.",
    page: "/app/expenses",
    unit: "Claims",
    columns: [
      ...PERSON,
      date("date", "Spent on date"),
      text("month", "Month"),
      text("spent_for", "Spent on"),
      { ...text("claim_status", "Status"), always: true },
      date("pay_date", "Pay date"),
      money("amount", "Amount"),
    ],
    starts: ["date", "name", "spent_for", "claim_status", "amount"],
    time: "period",
    peopleStatus: false,
    statuses: Object.entries(EXPENSE_STATUS_TEXT).map(([value, label]) => ({ value, label })),
  },
  {
    id: "costs",
    label: "Costs",
    about:
      "One row for each cost in each month it counts, as on Costs. Dates take in their whole months; 12 at most.",
    page: "/app/costs",
    unit: "Entries",
    person: false,
    columns: [
      text("month", "Month"),
      text("cost_category", "Category"),
      text("cost_for", "For"),
      text("cost_name", "Which one"),
      text("rebillable", "To bill the client"),
      money("amount", "Amount"),
    ],
    starts: ["month", "cost_category", "cost_for", "cost_name", "amount"],
    time: "period",
    peopleStatus: false,
    statuses: [],
  },
  {
    id: "invoices",
    label: "Invoices",
    about: "One row for each posted invoice issued in the dates, as it stands today.",
    page: "/app/invoices",
    unit: "Invoices",
    person: false,
    columns: [
      text("number", "Number"),
      text("client", "Client"),
      text("contract", "Contract"),
      date("issue_date", "Issue date"),
      date("due_date", "Due date"),
      text("month", "Month"),
      text("invoice_status", "Status"),
      money("total", "Total"),
      money("paid", "Paid"),
      money("wht", "WHT withheld"),
      money("vat_withheld", "VAT withheld"),
      money("credited", "Credited"),
      money("released", "Returned as credit"),
      money("outstanding", "Outstanding"),
      text("by_hand", "By hand"),
    ],
    starts: ["number", "client", "issue_date", "invoice_status", "total", "outstanding"],
    time: "period",
    peopleStatus: false,
    statuses: [
      { value: "unpaid", label: "Unpaid" },
      { value: "part_paid", label: "Part paid" },
      { value: "overdue", label: "Overdue" },
      { value: "paid", label: "Paid" },
      { value: "credited", label: "Credited" },
    ],
  },
  {
    id: "pay",
    label: "Pay",
    about:
      "One row for each released payslip, as on Pay staff: a run belongs to the month its pay period ends in, and dates take in their whole months. Departments are today's.",
    page: "/app/payroll",
    unit: "Payslips",
    columns: [
      text("month", "Month"),
      date("pay_date", "Pay date"),
      text("run", "Run"),
      ...PERSON,
      money("gross", "Gross pay"),
      money("paye", "PAYE"),
      money("pension_employee", "Employee pension"),
      money("pension_employer", "Employer pension"),
      money("nhf", "NHF"),
      money("other_deductions", "Other deductions"),
      money("expenses_repaid", "Expenses repaid"),
      money("net", "Take-home"),
      money("nsitf", "NSITF"),
      money("itf", "ITF"),
      money("employer_cost", "Employer cost"),
    ],
    starts: ["month", "name", "department", "gross", "net"],
    time: "period",
    peopleStatus: false,
    statuses: [],
  },
];

export function reportSource(id: string): ReportSource | undefined {
  return REPORT_SOURCES.find((s) => s.id === id);
}

export const PERIODS = [
  { value: "this_month", label: "This month" },
  { value: "last_month", label: "Last month" },
  { value: "last_3_months", label: "Last 3 full months" },
  { value: "this_year", label: "This year" },
  { value: "custom", label: "Choose dates" },
] as const;
export type Period = (typeof PERIODS)[number]["value"];

export const PEOPLE_CHOICES = [
  { value: "active", label: "Active" },
  { value: "ended", label: "Ended" },
  { value: "any", label: "Active and ended" },
] as const;
export type PeopleChoice = (typeof PEOPLE_CHOICES)[number]["value"];

export interface ReportFilters {
  /** Dated sources. A saved "last month" is always last month. */
  period: Period;
  from: string;
  to: string;
  /** A leave year, or "" for this year. */
  year: string;
  /** A site id, "none", or "". */
  site: string;
  /** A department id (with those under it), "none", or "". */
  dept: string;
  /** A job title, "none", or "". */
  title: string;
  category: string;
  /** A saved group's id (slice 4.3a), or "". */
  group: string;
  people: PeopleChoice;
  /** The record's own status, or "". */
  status: string;
}

export interface ReportLayout {
  source: ReportSourceId;
  /** In the source's own order. */
  columns: string[];
  filters: ReportFilters;
  /** Rows with the same words and dates become one, their numbers added. */
  addUp: boolean;
}

export const DEFAULT_REPORT_FILTERS: ReportFilters = {
  period: "last_month",
  from: "",
  to: "",
  year: "",
  site: "",
  dept: "",
  title: "",
  category: "",
  group: "",
  people: "active",
  status: "",
};

export const FILTER_KEYS = Object.keys(DEFAULT_REPORT_FILTERS) as (keyof ReportFilters)[];

type RawParams = Record<string, string | string[] | undefined>;

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const YEAR = /^20\d{2}$/;

function all(value: string | string[] | undefined): string[] {
  return (Array.isArray(value) ? value : value === undefined ? [] : [value]).map((v) => v.trim());
}

/** The ticked columns in the source's order, with those every report of the kind holds. */
function withAlways(source: ReportSource, asked: ReadonlySet<string>): string[] {
  const ticked = source.columns.some((c) => asked.has(c.id));
  return source.columns.filter((c) => asked.has(c.id) || (ticked && c.always)).map((c) => c.id);
}

/**
 * The layout in a URL's search params, or null without a known kind of report. Unknown columns and
 * malformed filters are dropped; `columns` is empty when none was ticked.
 */
export function parseLayout(params: RawParams): ReportLayout | null {
  const one = (name: string) => all(params[name])[0] ?? "";
  const source = reportSource(one("source"));
  if (!source) return null;
  const asked = new Set(all(params.col));
  const id = (v: string) => (v === "none" || ID.test(v) ? v.toLowerCase() : "");
  const day = (v: string) => (DATE.test(v) ? v : "");
  const period = PERIODS.find((p) => p.value === one("period"))?.value ?? "last_month";
  const person = source.person !== false;
  const filters: ReportFilters = {
    period,
    from: source.time === "period" && period === "custom" ? day(one("from")) : "",
    to: source.time === "period" && period === "custom" ? day(one("to")) : "",
    year: source.time === "year" && YEAR.test(one("year")) ? one("year") : "",
    site: person ? id(one("site")) : "",
    dept: person ? id(one("dept")) : "",
    title: person ? one("title").replace(/\s+/g, " ").slice(0, 120) : "",
    category: person && /^[a-z_]{1,40}$/.test(one("category")) ? one("category") : "",
    group: person && ID.test(one("group")) ? one("group").toLowerCase() : "",
    people: PEOPLE_CHOICES.find((p) => p.value === one("people"))?.value ?? "active",
    status: source.statuses.find((s) => s.value === one("status"))?.value ?? "",
  };
  return {
    source: source.id,
    columns: withAlways(source, asked),
    filters,
    addUp: one("addup") === "1",
  };
}

/** The filters that differ from the defaults, as a saved report keeps them. */
export function changedFilters(filters: ReportFilters): Record<string, string> {
  return Object.fromEntries(
    FILTER_KEYS.filter((k) => filters[k] !== DEFAULT_REPORT_FILTERS[k]).map((k) => [k, filters[k]]),
  );
}

/** The layout as search params: parseLayout reads it back. */
export function layoutParams(layout: ReportLayout): URLSearchParams {
  const params = new URLSearchParams({ source: layout.source });
  for (const c of layout.columns) params.append("col", c);
  for (const [k, v] of Object.entries(changedFilters(layout.filters))) params.set(k, v);
  if (layout.addUp) params.set("addup", "1");
  return params;
}

function lastDay(year: number, month: number): string {
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

/** The first and last day of `today`'s month moved by `months`. */
function monthSpan(today: string, months: number): { from: string; to: string } {
  const at = new Date(
    Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 + months, 1),
  );
  const year = at.getUTCFullYear();
  const month = at.getUTCMonth() + 1;
  return { from: `${year}-${String(month).padStart(2, "0")}-01`, to: lastDay(year, month) };
}

/** The leave years a report offers: this one and the three before it, newest first. */
export function leaveYears(today: string): string[] {
  return [0, 1, 2, 3].map((n) => String(Number(today.slice(0, 4)) - n));
}

/** The most days one report covers. */
export const MAX_PERIOD_DAYS = 366;

/**
 * The dates a dated report covers on `today` (the company's date), or null when chosen dates are
 * missing, the wrong way round or more than a year apart.
 */
export function reportDates(
  filters: Pick<ReportFilters, "period" | "from" | "to">,
  today: string,
): { from: string; to: string } | null {
  switch (filters.period) {
    case "this_month":
      return monthSpan(today, 0);
    case "last_month":
      return monthSpan(today, -1);
    case "last_3_months":
      return { from: monthSpan(today, -3).from, to: monthSpan(today, -1).to };
    case "this_year":
      return { from: `${today.slice(0, 4)}-01-01`, to: `${today.slice(0, 4)}-12-31` };
    case "custom": {
      const { from, to } = filters;
      if (!DATE.test(from) || !DATE.test(to) || to < from) return null;
      const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
      return days <= MAX_PERIOD_DAYS ? { from, to } : null;
    }
  }
}

export interface ReportTable {
  columns: ReportColumn[];
  rows: ReportValue[][];
}

export function adds(kind: ColumnKind): boolean {
  return kind === "count" || kind === "money";
}

/**
 * The chosen columns of a source's rows. With `addUp`, rows alike in every word and date column
 * become one, their numbers added (money in kobo, as bigint), with a count of the rows behind each;
 * the result is ordered by those columns.
 */
export function buildTable(
  source: ReportSource,
  layout: Pick<ReportLayout, "columns" | "addUp">,
  records: readonly Readonly<Record<string, ReportValue>>[],
): ReportTable {
  const columns = source.columns.filter((c) => c.always || layout.columns.includes(c.id));
  const cells = (r: Readonly<Record<string, ReportValue>>) =>
    columns.map((c) => r[c.id] ?? (adds(c.kind) ? (c.kind === "money" ? 0n : 0) : ""));
  if (!layout.addUp) return { columns, rows: records.map(cells) };

  const groups = new Map<string, { row: ReportValue[]; count: number }>();
  for (const record of records) {
    const row = cells(record);
    const key = JSON.stringify(row.filter((_, i) => !adds(columns[i]!.kind)));
    const found = groups.get(key);
    if (!found) {
      groups.set(key, { row, count: 1 });
      continue;
    }
    found.count += 1;
    columns.forEach((c, i) => {
      if (c.kind === "money") found.row[i] = (found.row[i] as bigint) + (row[i] as bigint);
      if (c.kind === "count") found.row[i] = (found.row[i] as number) + (row[i] as number);
    });
  }
  const grouped = [...groups.values()].sort((a, b) => {
    for (let i = 0; i < columns.length; i += 1) {
      if (adds(columns[i]!.kind)) continue;
      const order = String(a.row[i]).localeCompare(String(b.row[i]), "en", { numeric: true });
      if (order !== 0) return order;
    }
    return 0;
  });
  return {
    columns: [...columns, { id: "rows", label: source.unit, kind: "count" }],
    rows: grouped.map((g) => [...g.row, g.count]),
  };
}
