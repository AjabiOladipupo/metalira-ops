/**
 * Day filters on /app/timesheets (slice TS.2, owner, 7 Dec 2026): pure and browser-safe. They sit
 * next to the People filters (slice TS.1) in the URL and, like them, only narrow the days the
 * caller may already read:
 *
 *   from, to  dates inside the chosen pay period (YYYY-MM-DD); a date outside it is moved to the
 *             period's edge, and a `from` after `to` swaps them
 *   day       the day's status: pending (still to decide: pending or disputed), approved or
 *             rejected (slice TS.3, for bulk reopen of rejected days); any other value means
 *             any status
 *
 * Slice TS.3 (owner, 12 Dec 2026) adds the approved hours range:
 *
 *   hfrom, hto  hours, decimals allowed (4, 10.5), 0 to 24, both included. Approved hours are
 *               the hours the row shows: worked plus overtime minutes (`workedMinutes +
 *               otMinutes`), which on an approved day are the minutes the approval decided
 *               (its decision snapshot and its Work Unit's quantity plus overtime). A reversed
 *               range is swapped. With either bound set only APPROVED days are shown: pending,
 *               disputed and rejected days have no approved hours, so they are hidden (Claude
 *               default under the owner's delegation, 12 Dec 2026). Rejected days are found
 *               with Day status Rejected (or Any) and no hours range.
 */

export const DAY_STATUSES = ["pending", "approved", "rejected"] as const;
export type DayStatusFilter = (typeof DAY_STATUSES)[number] | "";

export const DAY_STATUS_LABELS: Record<(typeof DAY_STATUSES)[number], string> = {
  pending: "Pending (includes disputed)",
  approved: "Approved",
  rejected: "Rejected",
};

export interface DayFilters {
  /** Empty when the period's first day. */
  from: string;
  /** Empty when the period's last day. */
  to: string;
  day: DayStatusFilter;
  /** Approved hours, at least (as typed, normalised: "10.5"); empty when not set. */
  hoursFrom: string;
  /** Approved hours, at most; empty when not set. */
  hoursTo: string;
}

/** Hours with up to 2 decimals, 0 to 24. */
const HOURS = /^\d{1,2}(\.\d{1,2})?$/;

/** The hours typed, normalised ("08.50" to "8.5"), or "" when not a number of hours 0 to 24. */
export function parseHours(value: string): string {
  const v = value.trim().replace(/^\./, "0.");
  if (!HOURS.test(v)) return "";
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 24 ? String(n) : "";
}

/** Hours (as parseHours gives them) in whole minutes, rounded half up; null when empty. */
export function hoursToMinutes(hours: string): number | null {
  if (!hours) return null;
  return Math.round(Number(hours) * 60);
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
  let hoursFrom = parseHours(first(params.hfrom));
  let hoursTo = parseHours(first(params.hto));
  if (hoursFrom && hoursTo && Number(hoursFrom) > Number(hoursTo)) {
    [hoursFrom, hoursTo] = [hoursTo, hoursFrom];
  }
  return { from, to, day, hoursFrom, hoursTo };
}

/** How many day filters are on (for the filter count and "Clear filters"). */
export function dayFilterCount(filters: DayFilters): number {
  return (
    (filters.from || filters.to ? 1 : 0) +
    (filters.day ? 1 : 0) +
    (filters.hoursFrom || filters.hoursTo ? 1 : 0)
  );
}

/** The day filters as URL params. */
export function dayFilterParams(filters: DayFilters): URLSearchParams {
  const search = new URLSearchParams();
  if (filters.from) search.set("from", filters.from);
  if (filters.to) search.set("to", filters.to);
  if (filters.day) search.set("day", filters.day);
  if (filters.hoursFrom) search.set("hfrom", filters.hoursFrom);
  if (filters.hoursTo) search.set("hto", filters.hoursTo);
  return search;
}

/**
 * The days inside the dates with the chosen status and, when a range of approved hours is set,
 * approved with worked plus overtime minutes inside it (pure).
 */
export function filterDaysByDay<
  T extends { workDate: string; status: string; workedMinutes: number; otMinutes: number },
>(days: readonly T[], filters: DayFilters): T[] {
  const min = hoursToMinutes(filters.hoursFrom);
  const max = hoursToMinutes(filters.hoursTo);
  return days.filter((d) => {
    if (filters.from && d.workDate < filters.from) return false;
    if (filters.to && d.workDate > filters.to) return false;
    if (min !== null || max !== null) {
      if (d.status !== "approved") return false;
      const minutes = d.workedMinutes + d.otMinutes;
      if (min !== null && minutes < min) return false;
      if (max !== null && minutes > max) return false;
    }
    if (filters.day === "pending") return d.status === "pending" || d.status === "disputed";
    if (filters.day === "approved") return d.status === "approved";
    if (filters.day === "rejected") return d.status === "rejected";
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
