/**
 * Day filters on /app/timesheets (slice TS.2, owner, 7 Dec 2026): pure and browser-safe. They sit
 * next to the People filters (slice TS.1) in the URL and, like them, only narrow the days the
 * caller may already read:
 *
 *   from, to  dates inside the chosen pay period (YYYY-MM-DD); a date outside it is moved to the
 *             period's edge, and a `from` after `to` swaps them
 *   day       the day's status: pending (still to decide: pending or disputed) or approved;
 *             any other value means any status
 */

export const DAY_STATUSES = ["pending", "approved"] as const;
export type DayStatusFilter = (typeof DAY_STATUSES)[number] | "";

export const DAY_STATUS_LABELS: Record<(typeof DAY_STATUSES)[number], string> = {
  pending: "Pending (includes disputed)",
  approved: "Approved",
};

export interface DayFilters {
  /** Empty when the period's first day. */
  from: string;
  /** Empty when the period's last day. */
  to: string;
  day: DayStatusFilter;
}

type RawParams = Record<string, string | string[] | undefined>;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function first(value: string | string[] | undefined): string {
  const v = Array.isArray(value) ? value[0] : value;
  return typeof v === "string" ? v.trim() : "";
}

function validDate(value: string): string {
  if (!ISO_DATE.test(value)) return "";
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value ? value : "";
}

/** Reads the day filters from the URL, kept inside the period [start, end]. */
export function parseDayFilters(
  params: RawParams,
  period: { start: string; end: string },
): DayFilters {
  const clamp = (v: string) => (v < period.start ? period.start : v > period.end ? period.end : v);
  let from = validDate(first(params.from));
  let to = validDate(first(params.to));
  if (from) from = clamp(from);
  if (to) to = clamp(to);
  if (from && to && from > to) [from, to] = [to, from];
  if (from === period.start) from = "";
  if (to === period.end) to = "";
  const raw = first(params.day);
  const day = (DAY_STATUSES as readonly string[]).includes(raw) ? (raw as DayStatusFilter) : "";
  return { from, to, day };
}

/** How many day filters are on (for the filter count and "Clear filters"). */
export function dayFilterCount(filters: DayFilters): number {
  return (filters.from || filters.to ? 1 : 0) + (filters.day ? 1 : 0);
}

/** The day filters as URL params. */
export function dayFilterParams(filters: DayFilters): URLSearchParams {
  const search = new URLSearchParams();
  if (filters.from) search.set("from", filters.from);
  if (filters.to) search.set("to", filters.to);
  if (filters.day) search.set("day", filters.day);
  return search;
}

/** The days inside the dates with the chosen status (pure). */
export function filterDaysByDay<T extends { workDate: string; status: string }>(
  days: readonly T[],
  filters: DayFilters,
): T[] {
  return days.filter((d) => {
    if (filters.from && d.workDate < filters.from) return false;
    if (filters.to && d.workDate > filters.to) return false;
    if (filters.day === "pending") return d.status === "pending" || d.status === "disputed";
    if (filters.day === "approved") return d.status === "approved";
    return true;
  });
}

/** Slice TS.2: a new period keeps the filters but drops the dates, which belong to the old one. */
export function periodQuery(period: string, filterQuery: string): string {
  const params = new URLSearchParams(filterQuery);
  params.delete("from");
  params.delete("to");
  params.delete("period");
  return new URLSearchParams([["period", period], ...params]).toString();
}
