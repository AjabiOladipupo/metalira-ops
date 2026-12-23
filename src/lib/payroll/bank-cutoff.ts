import { addDays, formatDate } from "@/lib/dates";

/**
 * The last safe day to approve a worker's bank details before a pay day (slice 13.1,
 * docs/PHASE_13.md). Pure. The database holds every approved change for 72 hours
 * (`bank_detail_changes.applies_after`), and the bank file pays the account in force when it is
 * made. The 7-day hold of rule 10 is only for the company's own bank account, never a worker's.
 *
 * "Safe" is by the calendar day: approved at any hour of that day, the details are in force before
 * the day the bank file is made begins. That day is pay day, or the last working day before it when
 * pay day is a Saturday, a Sunday or one of the company's holidays. A file made earlier needs the
 * approval earlier too, so the sentences say so. Display only: the run's pay date never moves.
 */
export const WORKER_BANK_HOLD_HOURS = 72;

const HOLD_DAYS = WORKER_BANK_HOLD_HOURS / 24;
/** Whole days before the bank file is made that an approval at any hour is in force. */
const SAFE_DAYS = HOLD_DAYS + 1;

/** Pay day, or the last working day before it. `holidays` are the company's, as YYYY-MM-DD. */
export function bankFileDay(payDate: string, holidays: readonly string[]): string {
  const off = new Set(holidays);
  let day = payDate;
  while ([0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay()) || off.has(day)) {
    day = addDays(day, -1);
  }
  return day;
}

export function lastSafeBankDay(payDate: string, holidays: readonly string[]): string {
  return addDays(bankFileDay(payDate, holidays), -SAFE_DAYS);
}

/** The first sentence below, alone (Lira's morning brief, slice ML.1). For a day not gone yet. */
export function lastSafeBankDayText(today: string, payDate: string, last: string): string {
  const pay = formatDate(payDate);
  return today === last
    ? `Today is the last safe day to approve bank details for the ${pay} pay day.`
    : `Last safe day to approve bank details for the ${pay} pay day: ${formatDate(last)}.`;
}

/** The sentence every screen uses. A pay day already gone is one whose run isn't released yet. */
export function bankCutoffText(
  today: string,
  payDate: string,
  holidays: readonly string[],
): string {
  if (today > payDate) {
    return `Pay day was ${formatDate(payDate)}. Details approved today can be used from ${formatDate(addDays(today, HOLD_DAYS))}.`;
  }
  const fileDay = bankFileDay(payDate, holidays);
  const last = lastSafeBankDay(payDate, holidays);
  const pay = formatDate(payDate);
  const moved = fileDay !== payDate;
  const counted = moved
    ? ` Pay day is a weekend or a holiday, so this counts from ${formatDate(fileDay)}, the last working day before it.`
    : "";
  if (today <= last) {
    return `${lastSafeBankDayText(today, payDate, last)}${counted} A second person approves, then they wait 72 hours. Make the bank file on ${moved ? formatDate(fileDay) : "pay day"}, or approve at least ${SAFE_DAYS} days before you make it.`;
  }
  const ready = addDays(today, HOLD_DAYS);
  const passed = `The last safe day to approve bank details for the ${pay} pay day was ${formatDate(last)}.${counted}`;
  if (ready === fileDay) {
    return `${passed} Details approved now can be used from this same time on ${formatDate(ready)}${moved ? "" : ", pay day itself"}. Make the bank file after that; pay may arrive late.`;
  }
  const late = ready > payDate ? "after pay day" : "after that working day";
  return `${passed} Details approved today can't be used until ${formatDate(ready)}, ${late}. Those people can be left out of the bank file and paid separately once their details are ready.`;
}
