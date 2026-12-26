/**
 * Headcount plan (slice 5.3a; docs/PHASE_12_WAVE_5.md): planned people against actual, by branch or
 * department and month. Counts only; no money anywhere in it. Months are `YYYY-MM-01`.
 */
export const HEADCOUNT_KEEPERS = ["owner", "super_admin", "hr"] as const;

/** How many months one look shows. */
export const HEADCOUNT_MONTHS = 6;
/** A plan is set from this month to this many months ahead (the database checks the same). */
export const HEADCOUNT_AHEAD = 36;
/** How far back the page can look. */
export const HEADCOUNT_BACK = 12;

export interface HeadcountMonth {
  month: string;
  /** Null: nothing planned for this month. */
  planned: number | null;
  actual: number;
}

export interface HeadcountLine {
  siteId: string | null;
  departmentId: string | null;
  /** Null: everybody there. */
  jobTitle: string | null;
  place: string;
  months: HeadcountMonth[];
  /** Every dated change, oldest first. */
  changes: { month: string; planned: number | null }[];
}

export function addMonths(month: string, by: number): string {
  const d = new Date(`${month.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + by);
  return d.toISOString().slice(0, 10);
}

export const monthStart = (day: string) => `${day.slice(0, 7)}-01`;

export function monthName(month: string): string {
  return new Intl.DateTimeFormat("en-NG", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${month.slice(0, 7)}-01T00:00:00Z`));
}

/** The month a page was asked to start from, kept within what can be shown; `current` otherwise. */
export function chooseFirstMonth(asked: string, current: string): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(asked)) return current;
  const month = `${asked}-01`;
  return month < addMonths(current, -HEADCOUNT_BACK) || month > addMonths(current, HEADCOUNT_AHEAD)
    ? current
    : month;
}

export type Gap = { kind: "short" | "over" | "met" | "none"; by: number };

export function gapOf({ planned, actual }: Pick<HeadcountMonth, "planned" | "actual">): Gap {
  if (planned === null) return { kind: "none", by: 0 };
  if (actual < planned) return { kind: "short", by: planned - actual };
  if (actual > planned) return { kind: "over", by: actual - planned };
  return { kind: "met", by: 0 };
}

export function gapWords(gap: Gap): string {
  if (gap.kind === "short") return `${gap.by.toLocaleString("en-NG")} short`;
  if (gap.kind === "over") return `${gap.by.toLocaleString("en-NG")} over`;
  return gap.kind === "met" ? "As planned" : "No plan";
}

/**
 * "3 short in Ikeja (Cashier) from March 2027", for each line's first short month from `current` on.
 * A month gone by is never "from": only what is still to be filled is said. When the months shown
 * start after this one, it says "in <month>".
 */
export function shortSentences(lines: readonly HeadcountLine[], current: string): string[] {
  return lines.flatMap((line) => {
    const first = line.months.find((m) => m.month >= current && gapOf(m).kind === "short");
    if (!first) return [];
    const who = line.jobTitle ? ` (${line.jobTitle})` : "";
    // A window that starts later can't tell when the shortfall began, so it says "in".
    const later = (line.months[0]?.month ?? current) > current;
    const when =
      first.month === current ? "now" : `${later ? "in" : "from"} ${monthName(first.month)}`;
    return [`${gapOf(first).by.toLocaleString("en-NG")} short in ${line.place}${who} ${when}`];
  });
}
