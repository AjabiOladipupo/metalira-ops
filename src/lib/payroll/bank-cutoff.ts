import { addDays, formatDate } from "@/lib/dates";

/**
 * The last safe day to approve a worker's bank details before a pay day (slice 13.1,
 * docs/PHASE_13.md). Pure. The database holds every approved change for 72 hours
 * (`bank_detail_changes.applies_after`), and the bank file pays the account in force when it is
 * made. The 7-day hold of rule 10 is only for the company's own bank account, never a worker's.
 *
 * "Safe" is by the calendar day: approved at any hour of that day, the details are in force before
 * the pay day begins, so a bank file made at any time on the pay day includes them.
 */
export const WORKER_BANK_HOLD_HOURS = 72;

const HOLD_DAYS = WORKER_BANK_HOLD_HOURS / 24;

export function lastSafeBankDay(payDate: string): string {
  return addDays(payDate, -(HOLD_DAYS + 1));
}

/** The sentence every screen uses, or null once the pay day has gone. */
export function bankCutoffText(today: string, payDate: string): string | null {
  if (today > payDate) return null;
  const last = lastSafeBankDay(payDate);
  const pay = formatDate(payDate);
  if (today < last) {
    return `Last safe day to approve bank details for the ${pay} pay day: ${formatDate(last)}. A second person approves, then they wait 72 hours.`;
  }
  if (today === last) {
    return `Today is the last safe day to approve bank details for the ${pay} pay day. A second person approves, then they wait 72 hours.`;
  }
  const ready = addDays(today, HOLD_DAYS);
  const passed = `The last safe day to approve bank details for the ${pay} pay day was ${formatDate(last)}.`;
  return ready <= payDate
    ? `${passed} Details approved today can be used 72 hours later, during pay day itself: make the bank file after that.`
    : `${passed} Details approved today can't be used until ${formatDate(ready)}, after pay day. Those people can be left out of the bank file and paid separately once their details are ready.`;
}
