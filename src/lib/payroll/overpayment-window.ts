import { sumKobo, type Kobo } from "@/lib/money";

import { overpaymentTooOld } from "./ytd";

/**
 * The 3-month window on a carried overpayment (slice LW.1; Labour Act s.5(5), the employment
 * lawyer's answer 4 of 4 Dec 2026). Pure.
 *
 * Only an overpayment paid in the 3 months before the payslip that actually takes the deduction
 * may be deducted from wages without the worker's agreement. A correction (a deduction that names
 * a released payslip) is checked against the run's pay date when it is added and again at
 * approval; the part of it a payslip can't take (the one-third cap, or what the month's pay can
 * bear) is carried in the worker's single carried balance. This file follows those carried parts
 * ("lots") through the worker's posted payslips, so the next run that would take one measures it
 * again against its own pay date, and writes off (never takes) a lot whose overpayment is now
 * outside the window. The run shows it as a warning: recover it another way, outside payroll.
 *
 * The carried balance is one number, so which part of it a settlement paid is a reading. This one
 * favours the worker: a settlement pays the balance's other parts (loans, advances, leave arrears)
 * first, and among overpayment lots the most recent overpayment first, so the oldest overpayment
 * stays outstanding longest and falls out of the window first.
 */

/** One carried part of a correction: the overpaid payslip's pay date and what is still owed. */
export interface CorrectionLot {
  /** The pay date of the payslip that was overpaid (the run it corrects). */
  overpaidOn: string;
  kobo: Kobo;
}

/** A posted payslip of the worker, in the engine's carry order (as src/lib/payroll/carried.ts). */
export interface LotSlip {
  /** Σ carried_deduction lines: what this payslip settled from the balance brought in. */
  settledKobo: Kobo;
  /** What this payslip wrote off as outside the window (its `carry_window_passed` trace step). */
  writtenOffKobo: Kobo;
  /** carried_forward_kobo: the balance after this payslip. */
  carriedForwardKobo: Kobo;
  /** The corrections this payslip deducted and the part of each it couldn't take (carried). */
  corrections: readonly CorrectionLot[];
}

const total = (lots: readonly CorrectionLot[]) => sumKobo(lots.map((l) => l.kobo));

/** Newest overpayment first: the order a settlement pays lots in, and a trim takes them. */
const newestFirst = (a: CorrectionLot, b: CorrectionLot) =>
  b.overpaidOn.localeCompare(a.overpaidOn);

/** Takes `amount` off the lots, newest overpayment first. */
function consume(lots: CorrectionLot[], amount: Kobo): CorrectionLot[] {
  let left = amount;
  const out: CorrectionLot[] = [];
  for (const lot of [...lots].sort(newestFirst)) {
    if (left <= 0n) {
      out.push(lot);
      continue;
    }
    const used = lot.kobo < left ? lot.kobo : left;
    left -= used;
    if (lot.kobo - used > 0n) out.push({ ...lot, kobo: lot.kobo - used });
  }
  return out;
}

/** Takes `amount` off the lots, oldest overpayment first (a write-off removes the oldest). */
function consumeOldest(lots: CorrectionLot[], amount: Kobo): CorrectionLot[] {
  let left = amount;
  const out: CorrectionLot[] = [];
  for (const lot of [...lots].sort((a, b) => a.overpaidOn.localeCompare(b.overpaidOn))) {
    if (left <= 0n) {
      out.push(lot);
      continue;
    }
    const used = lot.kobo < left ? lot.kobo : left;
    left -= used;
    if (lot.kobo - used > 0n) out.push({ ...lot, kobo: lot.kobo - used });
  }
  return out;
}

/**
 * The correction lots still outstanding after the worker's posted payslips, replayed in order:
 * a payslip first writes off what it recorded (the oldest lots), then settles from the balance
 * (other parts first, then lots, newest first), then adds the parts of its own corrections it
 * couldn't take. The lots never exceed the balance (a trim takes the newest first). Ends at
 * `broughtKobo`, the balance the run being worked out brings in, when given.
 */
export function outstandingCorrectionLots(
  slips: readonly LotSlip[],
  broughtKobo?: Kobo,
): CorrectionLot[] {
  let lots: CorrectionLot[] = [];
  let balance = 0n;
  for (const s of slips) {
    if (s.writtenOffKobo > 0n) lots = consumeOldest(lots, s.writtenOffKobo);
    const afterWriteOff = balance - s.writtenOffKobo > 0n ? balance - s.writtenOffKobo : 0n;
    const other = afterWriteOff - total(lots) > 0n ? afterWriteOff - total(lots) : 0n;
    if (s.settledKobo > other) lots = consume(lots, s.settledKobo - other);
    lots.push(...s.corrections.filter((c) => c.kobo > 0n));
    balance = s.carriedForwardKobo > 0n ? s.carriedForwardKobo : 0n;
    if (total(lots) > balance) lots = consume(lots, total(lots) - balance);
  }
  if (broughtKobo !== undefined) {
    const brought = broughtKobo > 0n ? broughtKobo : 0n;
    if (total(lots) > brought) lots = consume(lots, total(lots) - brought);
  }
  return lots.sort((a, b) => a.overpaidOn.localeCompare(b.overpaidOn));
}

export interface WindowWriteOff {
  /** Σ the lots outside the window: not taken by this run. */
  writtenOffKobo: Kobo;
  /** Those lots, oldest first. */
  expired: CorrectionLot[];
}

/**
 * The lots whose overpayment was paid more than `maxMonths` months before `payDate` (the pay date
 * of the run that would take them): they can't be deducted any more.
 */
export function windowWriteOff(
  lots: readonly CorrectionLot[],
  payDate: string,
  maxMonths: number,
): WindowWriteOff {
  const expired = lots
    .filter((l) => l.kobo > 0n && overpaymentTooOld(l.overpaidOn, payDate, maxMonths))
    .sort((a, b) => a.overpaidOn.localeCompare(b.overpaidOn));
  return { writtenOffKobo: total(expired), expired };
}

/**
 * The part of one correction a payslip couldn't take, so it was carried: the correction's amount
 * less what its lines took (a clawback line is negative, an after-tax deduction line positive).
 */
export function correctionCarried(amountKobo: Kobo, lineAmounts: readonly Kobo[]): Kobo {
  const taken = sumKobo(lineAmounts.map((a) => (a < 0n ? -a : a)));
  return amountKobo - taken > 0n ? amountKobo - taken : 0n;
}
