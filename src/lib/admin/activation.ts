/**
 * Slice 11.15: measuring the first days. The admin portal shows, per customer company, how many
 * days passed from sign-up to each first step, and on the overview a funnel by sign-up month.
 * Pure and isomorphic: the dates and counts come from platform_admin_activation (migration
 * 20261223110000_admin_activation), counts and dates only, nothing about a person.
 *
 * Days are whole calendar days in Lagos time (no daylight saving, so a fixed one hour ahead of
 * UTC) from the sign-up date to the step's date. A step dated before sign-up counts as day 0.
 * A company counts in a window of N days only once it is N days old, so one that signed up
 * yesterday never lowers a "within 7 days" rate. The database works the same days out; the
 * RLS test pins the two together.
 */

export const MILESTONES = [
  { key: "first_site", label: "First site", short: "Site" },
  { key: "first_roster", label: "First roster published", short: "Roster" },
  { key: "first_clock_in", label: "First clock-in", short: "Clock-in" },
  { key: "first_invoice", label: "First invoice posted", short: "Invoice" },
  { key: "first_payroll", label: "First payroll released", short: "Payroll" },
] as const;

export type MilestoneKey = (typeof MILESTONES)[number]["key"];

/** The windows the funnel counts within, in days from sign-up. */
export const FUNNEL_WINDOWS = [7, 14, 30] as const;
export type FunnelWindow = (typeof FUNNEL_WINDOWS)[number];

const DAY_MS = 86_400_000;
const LAGOS_OFFSET_MS = 3_600_000;

/** The Lagos calendar date ("2026-12-21") of an instant. */
export function lagosDate(instant: string | Date): string {
  const ms = (typeof instant === "string" ? new Date(instant) : instant).getTime();
  if (Number.isNaN(ms)) throw new Error("Not a date.");
  return new Date(ms + LAGOS_OFFSET_MS).toISOString().slice(0, 10);
}

/** Whole days from one "YYYY-MM-DD" date to another (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** Days from sign-up to a step: null when the step has not happened, never below 0. */
export function daysToMilestone(signedUpAt: string, at: string | null): number | null {
  if (at === null) return null;
  return Math.max(0, daysBetween(lagosDate(signedUpAt), lagosDate(at)));
}

/** What the database returns for one company. */
export interface CompanyActivationInput {
  today: string;
  signed_up_at: string;
  first_site_at: string | null;
  first_roster_at: string | null;
  first_clock_in_at: string | null;
  first_invoice_at: string | null;
  first_payroll_at: string | null;
}

export interface MilestoneRow {
  key: MilestoneKey;
  label: string;
  /** The instant it happened, or null. */
  at: string | null;
  /** Whole days from sign-up, or null when it has not happened. */
  days: number | null;
}

export interface CompanyActivation {
  /** Whole days since sign-up (0 on the day). */
  ageDays: number;
  rows: MilestoneRow[];
  reached: number;
  /** The first step not reached yet, or null when all five are. */
  next: MilestoneRow | null;
}

const AT_FIELD: Record<MilestoneKey, keyof CompanyActivationInput> = {
  first_site: "first_site_at",
  first_roster: "first_roster_at",
  first_clock_in: "first_clock_in_at",
  first_invoice: "first_invoice_at",
  first_payroll: "first_payroll_at",
};

export function companyActivation(input: CompanyActivationInput): CompanyActivation {
  const rows: MilestoneRow[] = MILESTONES.map((m) => {
    const at = input[AT_FIELD[m.key]] as string | null;
    return { key: m.key, label: m.label, at, days: daysToMilestone(input.signed_up_at, at) };
  });
  return {
    ageDays: Math.max(0, daysBetween(lagosDate(input.signed_up_at), input.today)),
    rows,
    reached: rows.filter((r) => r.at !== null).length,
    next: rows.find((r) => r.at === null) ?? null,
  };
}

/** The counts the database returns for one sign-up month. */
export type MilestoneCounts = Record<MilestoneKey, number>;

export interface CohortInput {
  month: string;
  signed_up: number;
  ever: MilestoneCounts;
  /** Keyed "7", "14", "30": `eligible` companies old enough, and how many of them got there. */
  windows: Partial<Record<string, { eligible: number } & MilestoneCounts>>;
}

export interface FunnelCell {
  /** Companies that reached the step within the window (only those old enough count). */
  reached: number;
  /** Whole percent of the eligible companies, half up; null when none is old enough yet. */
  percent: number | null;
}

export interface FunnelWindowRow {
  window: FunnelWindow;
  /** Companies old enough for this window. */
  eligible: number;
  cells: Record<MilestoneKey, FunnelCell>;
}

export interface FunnelMonth {
  month: string;
  signedUp: number;
  /** Companies that have reached each step at any time. */
  ever: MilestoneCounts;
  windows: FunnelWindowRow[];
}

/** Whole percent of `part` in `whole`, half up. Null when `whole` is 0. */
export function percentOf(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  return Math.floor((part * 200 + whole) / (2 * whole));
}

function zeroCounts(): MilestoneCounts {
  return {
    first_site: 0,
    first_roster: 0,
    first_clock_in: 0,
    first_invoice: 0,
    first_payroll: 0,
  };
}

function windowRow(
  window: FunnelWindow,
  raw: ({ eligible: number } & MilestoneCounts) | undefined,
): FunnelWindowRow {
  const eligible = raw?.eligible ?? 0;
  const cells = {} as Record<MilestoneKey, FunnelCell>;
  for (const m of MILESTONES) {
    const reached = raw?.[m.key] ?? 0;
    cells[m.key] = { reached, percent: percentOf(reached, eligible) };
  }
  return { window, eligible, cells };
}

/** The funnel by sign-up month, newest month first, and the same counts over all of them. */
export function funnel(cohorts: CohortInput[]): { months: FunnelMonth[]; total: FunnelMonth } {
  const months: FunnelMonth[] = cohorts
    .map((c) => ({
      month: c.month,
      signedUp: c.signed_up,
      ever: { ...zeroCounts(), ...c.ever },
      windows: FUNNEL_WINDOWS.map((w) => windowRow(w, c.windows[String(w)])),
    }))
    .sort((a, b) => (a.month < b.month ? 1 : a.month > b.month ? -1 : 0));

  const total: FunnelMonth = {
    month: "total",
    signedUp: months.reduce((n, m) => n + m.signedUp, 0),
    ever: zeroCounts(),
    windows: FUNNEL_WINDOWS.map((w) => windowRow(w, undefined)),
  };
  for (const m of months) {
    for (const k of MILESTONES) total.ever[k.key] += m.ever[k.key];
  }
  total.windows = FUNNEL_WINDOWS.map((w) => {
    const raw = { eligible: 0, ...zeroCounts() };
    for (const m of months) {
      const row = m.windows.find((r) => r.window === w);
      if (!row) continue;
      raw.eligible += row.eligible;
      for (const k of MILESTONES) raw[k.key] += row.cells[k.key].reached;
    }
    return windowRow(w, raw);
  });
  return { months, total };
}

/** "3 days", "1 day", "Same day". */
export function daysLabel(days: number | null): string {
  if (days === null) return "Not yet";
  if (days === 0) return "Same day";
  return `${days} ${days === 1 ? "day" : "days"}`;
}
