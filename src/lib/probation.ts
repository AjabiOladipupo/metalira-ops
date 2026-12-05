/**
 * Probation dates (slice L2.18; docs/RULES_NIGERIA.md "Probation presets", confirm with an
 * adviser). Pure: shared by the screens, Lira's read and card, the reminder email and the tests.
 *
 * The owner kept preset A, "3 months, no extension" (3 Dec 2026); B and C were dropped. An
 * employment lawyer confirms preset A before it ships to customers. No Nigerian statute sets a
 * probation length; the Labour Act s.7(1) asks for a written statement of the main terms within 3
 * months of the start, which is a separate duty (not a probation rule).
 */

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export type ProbationPresetId = "three_months" | "none";

export interface ProbationPreset {
  id: ProbationPresetId;
  /** The docs' letter, for the presets the owner kept. */
  letter: "A" | null;
  label: string;
  /** Months from the start date; null for no probation. */
  months: number | null;
  extensionAllowed: false;
  description: string;
}

/**
 * The presets, exactly as docs/RULES_NIGERIA.md's table ("A, 3 months: 3 months from the start
 * date, no extension"; tests/unit/probation/probation-lib.test.ts compares them) plus "No
 * probation". Preset C's extension was dropped with it, so no preset allows one.
 */
export const PROBATION_PRESETS: readonly ProbationPreset[] = [
  {
    id: "three_months",
    letter: "A",
    label: "3 months",
    months: 3,
    extensionAllowed: false,
    description: "3 months from the start date, no extension.",
  },
  {
    id: "none",
    letter: null,
    label: "No probation",
    months: null,
    extensionAllowed: false,
    description: "People added from this date have no probation.",
  },
] as const;

export function probationPreset(id: string): ProbationPreset | null {
  return PROBATION_PRESETS.find((p) => p.id === id) ?? null;
}

/** HR is reminded this many days before a probation ends (docs/RULES_NIGERIA.md). */
export const PROBATION_REMINDER_DAYS = 14;

/** The note on every probation screen: preset A waits for an employment lawyer. */
export const PROBATION_ADVISER_NOTE =
  "Preset A is confirmed by the employment lawyer (4 Dec 2026): probation is 3 months; notice during probation is 1 day, and after 3 months the Labour Act minimums apply. Probation only applies if your employment contracts say so.";

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function iso(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * The last day of a probation of `months` starting on `start`: the day before the same date
 * `months` later, or that month's last day when the date doesn't exist there. The database works
 * it out the same way (private.probation_end_date). 2026-01-01 + 3 months ends 2026-03-31;
 * 2026-11-30 ends 2027-02-28; 2027-11-30 ends 2028-02-29.
 */
export function probationEndDate(start: string, months: number): string {
  const match = ISO_DATE.exec(start);
  if (!match || !Number.isInteger(months) || months < 1) {
    throw new RangeError(`Not a probation start: ${start}, ${months}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const index = month - 1 + months;
  const targetYear = year + Math.floor(index / 12);
  const targetMonth = (index % 12) + 1;
  const last = daysInMonth(targetYear, targetMonth);
  if (day > last) return iso(targetYear, targetMonth, last);
  const before = new Date(Date.UTC(targetYear, targetMonth - 1, day - 1));
  return iso(before.getUTCFullYear(), before.getUTCMonth() + 1, before.getUTCDate());
}

/**
 * The date the Labour Act s.7(1) written statement of terms is due by: 3 months after the start
 * (docs/RULES_NIGERIA.md). Shown with the probation; the same date as preset A's end.
 */
export function writtenStatementDue(start: string): string {
  return probationEndDate(start, 3);
}

export type ProbationDecision = "confirmed" | "extended" | "ended";

export type ProbationState =
  /** Undecided, more than 14 days to go. */
  | "on_probation"
  /** Undecided, ending within 14 days. */
  | "due"
  /** Undecided, past its end date: a person decides. Never "confirmed" on its own. */
  | "overdue"
  | "confirmed"
  | "ended"
  /** Undecided, and the employment ended another way. */
  | "left";

export const PROBATION_STATE_LABELS: Record<ProbationState, string> = {
  on_probation: "On probation",
  due: "Due for a decision",
  overdue: "Decision overdue",
  confirmed: "Confirmed",
  ended: "Ended during probation",
  left: "Left during probation",
};

/** Days from `from` to `to` (both ISO dates). */
export function daysBetween(from: string, to: string): number {
  const a = ISO_DATE.exec(from);
  const b = ISO_DATE.exec(to);
  if (!a || !b) throw new RangeError("Not ISO dates");
  const ms =
    Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3])) -
    Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]));
  return Math.round(ms / 86_400_000);
}

/**
 * A probation's state today. The latest final decision wins; without one, an employee who left
 * is "left", and otherwise the dates decide. The app never confirms anyone on its own.
 */
export function probationState(
  probation: { endsOn: string; decision: ProbationDecision | null; workerActive: boolean },
  today: string,
): ProbationState {
  if (probation.decision === "confirmed") return "confirmed";
  if (probation.decision === "ended") return "ended";
  if (!probation.workerActive) return "left";
  if (today > probation.endsOn) return "overdue";
  if (daysBetween(today, probation.endsOn) <= PROBATION_REMINDER_DAYS) return "due";
  return "on_probation";
}

/** "Ends in 9 days", "Ends today", "Ended 3 days ago". */
export function probationCountdown(endsOn: string, today: string): string {
  const days = daysBetween(today, endsOn);
  if (days === 0) return "Ends today";
  if (days === 1) return "Ends tomorrow";
  if (days > 1) return `Ends in ${days} days`;
  if (days === -1) return "Ended yesterday";
  return `Ended ${-days} days ago`;
}
