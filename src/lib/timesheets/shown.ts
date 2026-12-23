/**
 * The Timesheets list in parts (owner, 23 Dec 2026: "Yes, show 200 days at a time"): the first 200
 * days in the list's own order, and 200 more each time. `?show=` in the URL holds how many, so an
 * approval or a reload draws the same length again from the top of the order: nothing doubles or
 * falls between two parts. Every count, chart, filter and "Approve N clean" is still made from every
 * day; only the rows are fewer. Pure and browser-safe.
 */
export const DAYS_A_PART = 200;

/** How many days the URL asks for: whole parts, at least one. */
export function daysToShow(show: string | string[] | undefined): number {
  const n = typeof show === "string" && /^\d{1,6}$/.test(show) ? Number(show) : 0;
  return Math.max(1, Math.ceil(n / DAYS_A_PART)) * DAYS_A_PART;
}

const count = (n: number) => n.toLocaleString("en-NG");

/** Under the list: "Showing 200 of 5,000 days". Null for a list that fits in one part. */
export function shownText(shown: number, total: number): string | null {
  return total > DAYS_A_PART ? `Showing ${count(shown)} of ${count(total)} days` : null;
}

/** "Show 200 more", or what is left. Null when every day is shown. */
export function moreText(shown: number, total: number): string | null {
  return total > shown ? `Show ${count(Math.min(DAYS_A_PART, total - shown))} more` : null;
}
