import type { EarningsResult } from "@/lib/payroll/earnings";
import { formatDate } from "@/lib/dates";
import type { PayslipResult } from "@/lib/payroll/contract";
import type { AnomalyCode } from "@/lib/payroll/run";

/**
 * People who left before a pay cycle and are owed nothing (slice PS.2, docs/PHASE_5.md "Leavers with
 * nothing due"). A monthly-paid person's rostered days are never recorded as paid, so a run went on
 * finding them for about a year and made a payslip of ₦0 each month. The run now works them out as
 * before and then leaves them off, by name, when nothing at all is due either way. Pure.
 */

/** Warnings about details a payslip of ₦0 doesn't need: they don't keep somebody on the run. */
export const DETAILS_ONLY: ReadonlySet<AnomalyCode> = new Set<AnomalyCode>([
  "no_pension_details",
  "bank_missing",
  "bank_not_checked",
  "no_opening_balance",
  "net_change",
  "rent_relief_unverified",
  "no_rostered_days",
  "roster_pattern_unknown",
  // Payroll never refunds it (the tax office does), and it only grows as months pass after they left.
  "paye_overwithheld",
]);

export interface NothingDueCheck {
  endDate: string | null;
  periodStart: string;
  /** What the engine worked out; null when it couldn't. */
  payslip: PayslipResult | null;
  earnings: EarningsResult;
  /** Items added to the run for them. */
  adjustments: number;
  /** The balance an earlier payslip carried to this run. */
  carriedKobo: bigint;
  /** Leave decided after its cycle was paid waits for them. */
  leaveCorrections: boolean;
  /** Every warning and problem this run has about them. */
  warnings: readonly AnomalyCode[];
}

/** Nothing is due to them or from them, and nothing about them needs a person. */
export function nothingDue(x: NothingDueCheck): boolean {
  // Their last cycle always stays, whatever it pays.
  if (x.endDate === null || x.endDate >= x.periodStart) return false;
  const s = x.payslip;
  if (s === null) return false;
  return (
    x.adjustments === 0 &&
    x.carriedKobo === 0n &&
    !x.leaveCorrections &&
    x.earnings.lines.length === 0 &&
    (x.earnings.deductions ?? []).length === 0 &&
    s.lines.every((l) => l.amountKobo === 0n && l.sources.length === 0) &&
    s.grossKobo === 0n &&
    s.netKobo === 0n &&
    s.employerCostKobo === 0n &&
    s.carriedForwardKobo === 0n &&
    x.warnings.every((w) => DETAILS_ONLY.has(w))
  );
}

export interface NothingDuePerson {
  workerId: string;
  name: string;
  staffId: string;
  endDate: string | null;
  /** Timesheet days of theirs still waiting for approval. */
  waitingDays: number;
  /** A loan or other recurring item with instalments still to come. */
  runningItem: boolean;
}

/** What this run didn't settle for them, or nothing: "1 day waiting for approval, a loan or recurring item running". */
export function notCheckedText(p: Pick<NothingDuePerson, "waitingDays" | "runningItem">): string {
  return [
    p.waitingDays > 0
      ? `${p.waitingDays} ${p.waitingDays === 1 ? "day" : "days"} waiting for approval`
      : null,
    p.runningItem ? "a loan or recurring item still running" : null,
  ]
    .filter((x) => x !== null)
    .join(", ");
}

/** "Left, nothing due: 3 people". */
export function nothingDueHeading(n: number): string {
  return `Left, nothing due: ${n} ${n === 1 ? "person" : "people"}`;
}

export function nothingDueSentence(people: readonly NothingDuePerson[]): string {
  return people.length === 0 ? "" : ` ${nothingDueHeading(people.length)}, not on this run.`;
}

const LISTED = 50;

/** One row with everybody's name, so whoever submits or approves can see who isn't on the run. */
export function nothingDueRows(
  people: readonly NothingDuePerson[],
): { label: string; after: string }[] {
  if (people.length === 0) return [];
  const names = people.slice(0, LISTED).map((p) => {
    const open = notCheckedText(p);
    return `${p.name} (${p.staffId}${p.endDate ? `, last day ${formatDate(p.endDate)}` : ""}${open ? `; has ${open}` : ""})`;
  });
  const more = people.length - names.length;
  return [
    {
      label: nothingDueHeading(people.length),
      after: `${names.join(", ")}${more > 0 ? ` and ${more} more on the run page` : ""}`,
    },
  ];
}
