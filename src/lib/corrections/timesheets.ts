import { formatMinutes } from "@/lib/timesheets/minutes";

import type { CorrectionExplainer } from "./explainer";

/**
 * Slice 11.13: the three lines above a single timesheet day's "Reopen" and "Adjust hours". The
 * bulk screens already show their own preview (TS.1, TS.3) and keep it. Pure: the minutes are the
 * day's own, as the day panel prints them.
 */

interface DayFacts {
  workerName: string;
  /** "Mon 3 Nov", as the panel prints it. */
  dateLabel: string;
  workedMinutes: number;
  otMinutes: number;
}

const hours = (d: DayFacts) =>
  `${formatMinutes(d.workedMinutes)} worked${d.otMinutes > 0 ? ` + ${formatMinutes(d.otMinutes)} overtime` : ""}`;

export interface ReopenDayFacts extends DayFacts {
  /** The decision the day carries now. */
  status: "approved" | "rejected";
  /** An approved day on a billable shift has a Work Unit that reopening cancels. */
  hasWorkUnit: boolean;
}

/** "Reopen" on an approved or rejected day. */
export function reopenDayExplainer(f: ReopenDayFacts): CorrectionExplainer {
  const pay =
    f.status === "rejected"
      ? "A rejected day isn't paid, and it stays unpaid until you approve it."
      : f.hasWorkUnit
        ? "Its approved work is cancelled, so the day isn't billed or paid until you approve it again. Approving records it again."
        : "The day stops counting toward pay until you approve it again.";
  return {
    happened: `${f.workerName}'s day on ${f.dateLabel} is ${f.status}: ${hours(f)}.`,
    changes: [
      `Reopening puts the day back to Needs decision. The ${formatMinutes(f.workedMinutes)} worked, the clock-ins and clock-outs, the corrections and the earlier decision stay on record; no hours change.`,
      pay,
    ],
    next: "Write why, choose Reopen day, then approve, adjust or reject the day again.",
    // Plain words, not the central map's: this builder runs in the timesheet board's client
    // bundle, which must not pull `@/lib/refusals` in. The day panel doesn't know whether a run
    // holds the day, so the line is conditional (MLTA8); a posted period never shows Reopen.
    notes: [
      "If this day is already in a payroll run, reopening is refused; Finance can return the run.",
    ],
  };
}

export interface AdjustDayFacts extends DayFacts {
  /** The clock-in and clock-out as 24-hour times of the day, or null when there is none. */
  clockIn: string | null;
  clockOut: string | null;
}

/** "Adjust hours" on a day waiting for a decision. */
export function adjustDayExplainer(f: AdjustDayFacts): CorrectionExplainer {
  const punches = `Clock-in ${f.clockIn ?? "none"}, clock-out ${f.clockOut ?? "none"}.`;
  return {
    happened: `${f.workerName}'s day on ${f.dateLabel} shows ${hours(f)}. ${punches}`,
    changes: [
      "Adjusting adds a correction with your reason and works the day's minutes out again. You see the minutes now and after before anything is saved.",
      "The original clock-ins and clock-outs and every earlier correction stay on record, and the worker is told. The day stays waiting for your decision until you approve or reject it.",
    ],
    next: "Choose what to correct and write a reason, choose Check the new hours, then Save correction.",
  };
}
