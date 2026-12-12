/**
 * Billing periods (slice 9.4). A subscription bills in months counted from its anchor, the day the
 * trial ended: period k runs from anchor + k months to anchor + (k + 1) months, end exclusive. A
 * day past the end of a shorter month is clamped to its last day, as Postgres does with
 * `date + interval 'n months'`, and each period is counted from the anchor (never from the period
 * before), so 31 Jan gives 28 Feb, 31 Mar, 30 Apr, 31 May. Pure, ISO dates.
 */

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

function parts(iso: string): [number, number, number] {
  const m = ISO.exec(iso);
  if (!m) throw new RangeError(`not an ISO date: ${iso}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function daysIn(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** `iso` plus `n` months, the day clamped to the month's last day. */
export function addMonthsClamped(iso: string, n: number): string {
  const [y, m, d] = parts(iso);
  const index = y * 12 + (m - 1) + n;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return `${pad(year, 4)}-${pad(month)}-${pad(Math.min(d, daysIn(year, month)))}`;
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysFrom(from: string, to: string): number {
  const [y1, m1, d1] = parts(from);
  const [y2, m2, d2] = parts(to);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function short(iso: string): string {
  const [y, m, d] = parts(iso);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** "1 Jan 2027 to 31 Jan 2027" for a period whose end is exclusive. */
export function periodLabel(start: string, endExclusive: string): string {
  const [y, m, d] = parts(endExclusive);
  const last = new Date(Date.UTC(y, m - 1, d - 1));
  const lastIso = `${last.getUTCFullYear()}-${pad(last.getUTCMonth() + 1)}-${pad(last.getUTCDate())}`;
  return `${short(start)} to ${short(lastIso)}`;
}

/** "December 2026" for the month an ISO date falls in. */
export function monthLabel(iso: string): string {
  const [y, m] = parts(iso);
  const names = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  return `${names[m - 1]} ${y}`;
}

/** The first day of the month `iso` falls in. */
export function monthStart(iso: string): string {
  const [y, m] = parts(iso);
  return `${pad(y, 4)}-${pad(m)}-01`;
}
