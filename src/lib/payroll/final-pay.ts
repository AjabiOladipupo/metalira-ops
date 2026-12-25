import { formatNaira, roundHalfUp, type Kobo } from "@/lib/money";

/**
 * Leavers' final-pay items (slice 5.9c, docs/RULES_NIGERIA.md adviser answer 19). Pure.
 *
 * A final-pay off-cycle run (slice 5.7b) takes typed items instead of a generic one-off earning.
 * Each item becomes one or two `payroll_adjustments` earning rows (written by the database's
 * `add_final_pay_item`), carrying the `taxable` and `pensionable` flags the gross-to-net engine
 * already honours, so the engine itself doesn't change:
 *
 * | Item                     | Calculation                          | Tax                         | Pension |
 * | ------------------------ | ------------------------------------ | --------------------------- | ------- |
 * | Pay in lieu of leave     | untaken days × annual basic ÷ annual | taxable                     | no      |
 * |                          | working days (260 by default)        |                             |         |
 * | Pay in lieu of notice    | notice days × basic daily rate       | taxable, unless part of a   | no      |
 * |                          |                                      | loss-of-office settlement   |         |
 * | Gratuity                 | entered by HR (contract)             | taxable                     | no      |
 * | Redundancy or loss of    | entered by HR (negotiated)           | exempt up to the cap (₦50m, | no      |
 * | employment               |                                      | per worker, cumulative)     |         |
 *
 * Notice pay's basic daily rate is the basic monthly pay of the pay version in force on the
 * worker's last day ÷ the company's `hourly_rate_divisor_days` (20): the divisor the pay policy
 * already uses for the normal rate (a product reading, flagged in RULES_NIGERIA.md). Leave in
 * lieu (slice LW.1, the employment lawyer's answer 7 of 4 Dec 2026) is unused days ÷ the
 * company's annual working days × annual basic (basic monthly × 12), on basic only: the annual
 * working days are a dated payroll setting, 260 when none is set. Daily and hourly pay rates get
 * no pre-fill.
 */

export const FINAL_PAY_ITEM_TYPES = [
  "leave_in_lieu",
  "notice_in_lieu",
  "gratuity",
  "loss_of_office",
] as const;
export type FinalPayItemType = (typeof FINAL_PAY_ITEM_TYPES)[number];

export interface FinalPayItemRule {
  label: string;
  /** When it is owed, for the form. */
  owed: string;
  calculation: string;
  tax: string;
  /** Every final-pay item is left out of the pension base (adviser answer 19). */
  pensionable: false;
  /** Days × basic daily rate, pre-filled. */
  byDays: boolean;
  source: string;
}

export const FINAL_PAY_ITEMS: Record<FinalPayItemType, FinalPayItemRule> = {
  leave_in_lieu: {
    label: "Pay in lieu of untaken leave",
    owed: "Owed by law on leaving, pro rata to the months worked, whatever the length of service (Labour Act s.18(1) and s.18(4)). Gross misconduct can forfeit only leave the contract gives above the statutory minimum, and only where the contract says so: the statutory part is still paid.",
    calculation:
      "Untaken days ÷ annual working days × annual basic (basic only). Days: yearly entitlement × months worked this leave year ÷ 12, less days taken.",
    tax: "Taxable. Not pensionable.",
    pensionable: false,
    byDays: true,
    source:
      "Labour Act s.18(1) and s.18(4); employment lawyer, 4 Dec 2026 (answer 7 and follow-up answer 7)",
  },
  notice_in_lieu: {
    label: "Pay in lieu of notice",
    owed: "Owed where notice isn't given (Labour Act s.11(6) to (9)).",
    calculation: "Notice days × basic daily rate.",
    tax: "Taxable, unless part of a redundancy or loss-of-office settlement. Not pensionable.",
    pensionable: false,
    byDays: true,
    source: "Labour Act s.11(6) to (9); tax adviser, answer 19",
  },
  gratuity: {
    label: "Gratuity",
    owed: "Only if the employment contract provides for it.",
    calculation: "The amount the contract gives, entered by HR.",
    tax: "Taxable. Not pensionable.",
    pensionable: false,
    byDays: false,
    source: "Employment contract; tax adviser, answer 19",
  },
  loss_of_office: {
    label: "Redundancy or loss-of-office compensation",
    owed: "Redundancy (Labour Act s.20); the amount is negotiated.",
    calculation: "The negotiated amount, entered by HR.",
    tax: "Exempt up to the cap a worker (₦50,000,000); only the excess is taxable. Not pensionable.",
    pensionable: false,
    byDays: false,
    source: "Labour Act s.20; tax adviser, answer 19",
  },
};

export function isFinalPayItemType(v: unknown): v is FinalPayItemType {
  return typeof v === "string" && (FINAL_PAY_ITEM_TYPES as readonly string[]).includes(v);
}

/** The starting cap, as stored on every rule set version (`loss_of_office_exempt_kobo`). */
export const LOSS_OF_OFFICE_EXEMPT_DEFAULT_KOBO: Kobo = 5_000_000_000n;

/** `iso` + `months` calendar months, the day clamped to the month's end (31 Jan + 1 = 28 Feb). */
function addMonthsClamped(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const index = y * 12 + (m - 1) + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

/**
 * Complete months of continuous service from the start date to the last day (money review M2):
 * the largest N with start + N months (the day clamped to the month's end) on or before the day
 * after the last day. 1 Jan to 30 Jun is 6; 31 Jan to 26 Feb is 0 and to 27 Feb is 1 (31 Jan
 * + 1 month is 28 Feb). The
 * database's private.payroll_complete_months is the same rule.
 */
export function serviceMonths(startDate: string, endDate: string): number {
  const after = addDaysIso(endDate, 1);
  if (after <= startDate) return 0;
  const [sy, sm] = startDate.split("-").map(Number) as [number, number];
  const [ay, am] = after.split("-").map(Number) as [number, number];
  let n = (ay - sy) * 12 + (am - sm);
  if (addMonthsClamped(startDate, n) > after) n -= 1;
  return Math.max(0, n);
}

function addDaysIso(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/**
 * When a leaver's final pay is due (slice LW.1, the employment lawyer's Lira work answer 1 of 4 Dec 2026):
 * at the end of the notice period, or on the termination date when notice is paid in lieu. The
 * app records both as the worker's last day (`end_date`), so the final pay is due on that day; a
 * run paying later is late. Null without a last day.
 */
export function finalPayDue(
  endDate: string | null | undefined,
  payDate: string,
): { dueOn: string; late: boolean } | null {
  if (!endDate) return null;
  return { dueOn: endDate, late: payDate > endDate };
}

/** The annual working days when the company hasn't set them (slice LW.1, owner default). */
export const DEFAULT_ANNUAL_WORKING_DAYS = 260;

/**
 * Leave in lieu (slice LW.1, the employment lawyer's answer 7): `days` ÷ annual working days ×
 * annual basic (basic monthly × 12), rounded half up once. The database's `add_final_pay_item`
 * checks the same figure.
 */
export function leaveInLieuAmount(
  days: number,
  basicMonthlyKobo: Kobo,
  annualWorkingDays: number,
): Kobo {
  // Slice 3.3: untaken leave can end in half a day.
  if (!Number.isInteger(days * 2) || days < 0.5) throw new RangeError("days must be whole or half");
  if (!Number.isInteger(annualWorkingDays) || annualWorkingDays < 200 || annualWorkingDays > 366) {
    throw new RangeError("bad annual working days");
  }
  if (basicMonthlyKobo < 0n) throw new RangeError("basic can't be negative");
  return roundHalfUp(BigInt(days * 2) * basicMonthlyKobo * 12n, BigInt(annualWorkingDays) * 2n);
}

/**
 * Notice pay: `days` × (basic monthly ÷ divisor days), rounded half up once: the database's
 * `add_final_pay_item` checks the same figure.
 */
export function basicDaysAmount(days: number, basicMonthlyKobo: Kobo, divisorDays: number): Kobo {
  if (!Number.isInteger(days) || days < 1) throw new RangeError("days must be a whole number");
  if (!Number.isInteger(divisorDays) || divisorDays < 1) throw new RangeError("bad divisor");
  if (basicMonthlyKobo < 0n) throw new RangeError("basic can't be negative");
  return roundHalfUp(BigInt(days) * basicMonthlyKobo, BigInt(divisorDays));
}

/**
 * The exempt and taxable parts of a loss-of-office payment (adviser answer 19): exempt up to the
 * cap, less what earlier payments of the worker already used (the conservative reading: the cap
 * is per worker, across all such payments). Parts sum to the amount.
 */
export function lossOfOfficeSplit(
  amountKobo: Kobo,
  capKobo: Kobo,
  usedKobo: Kobo,
): { exemptKobo: Kobo; taxableKobo: Kobo; roomKobo: Kobo } {
  if (amountKobo <= 0n) throw new RangeError("amount must be above 0");
  const room = capKobo - usedKobo > 0n ? capKobo - usedKobo : 0n;
  const exempt = amountKobo < room ? amountKobo : room;
  return { exemptKobo: exempt, taxableKobo: amountKobo - exempt, roomKobo: room };
}

/** Whether an item shares the loss-of-office exemption. */
export function usesExemption(type: FinalPayItemType, partOfSettlement: boolean): boolean {
  return type === "loss_of_office" || (type === "notice_in_lieu" && partOfSettlement);
}

/** What the database pre-fills from (`payroll_final_pay_prefill`), per worker on the run. */
export interface FinalPayPrefill {
  workerId: string;
  startDate: string;
  endDate: string;
  /** The pay version in force on the last day: monthly basic, or null for daily and hourly. */
  basicMonthlyKobo: Kobo | null;
  divisorDays: number;
  /** Slice LW.1: the annual working days in force on the last day (260 when none is set). */
  annualWorkingDays: number;
  /**
   * The leave-in-lieu pre-fill (owner decision, 25 Nov 2026), worked out by the database's
   * private.payroll_leave_in_lieu; null when the company has no active `annual` leave type.
   */
  leave: LeaveInLieuPrefill | null;
  /** The run's rule set cap and what earlier items of the worker already used. */
  exemptCapKobo: Kobo;
  exemptUsedKobo: Kobo;
  /**
   * Slice 5.10 (money review round 2, M1): item types the worker already has on another standing
   * run (not discarded, not reversed, drafts included). Another of the same type needs the
   * "further item" confirmation with a reason.
   */
  otherRunItemTypes?: readonly FinalPayItemType[];
}

/**
 * Yearly annual entitlement × complete months worked in the leave year ÷ 12, less days taken that
 * year, rounded down to whole days, whatever the length of service (slice LW.1, the employment
 * lawyer's follow-up answer 7 of 4 Dec 2026: Labour Act s.18(1) and s.18(4), no 6-month bar).
 */
export interface LeaveInLieuPrefill {
  entitlementDays: number;
  monthsInYear: number;
  takenDays: number;
  serviceMonths: number;
  /**
   * Slice 5.10 (M1): leave-in-lieu days already on other standing runs' items, taken off the
   * pre-fill so the same days aren't paid twice.
   */
  paidElsewhereDays?: number;
  /** Slice 3.3: days of a monthly year taken before they were earned. Shown, never deducted. */
  borrowedDays?: number;
  days: number;
  year: number;
}

/** The pre-fill's working, for the form: "15 days × 9 of 12 months, less 3 taken in 2026 = 8 days". */
export function leavePrefillText(leave: LeaveInLieuPrefill | null): string {
  if (leave === null) return "No annual leave type is set up: enter the days.";
  const elsewhere = leave.paidElsewhereDays ?? 0;
  return `${leave.entitlementDays} days a year × ${leave.monthsInYear} of 12 months, rounded down, less ${leave.takenDays} taken in ${leave.year}${elsewhere > 0 ? ` and ${elsewhere} already on another final-pay run` : ""} = ${leave.days} ${leave.days === 1 ? "day" : "days"}.`;
}

export interface FinalPayItemInput {
  type: FinalPayItemType;
  /** Leave and notice: days. */
  days: number | null;
  amountKobo: Kobo;
  partOfSettlement: boolean;
}

export interface FinalPayLine {
  label: string;
  amountKobo: Kobo;
  taxable: boolean;
  pensionable: false;
}

export interface FinalPayPlan {
  /** Days × basic daily rate (leave and notice on a monthly rate); null otherwise. */
  computedKobo: Kobo | null;
  exemptKobo: Kobo;
  taxableKobo: Kobo;
  /** HR changed the pre-filled days or amount, so a reason for the change is needed. */
  needsChangeReason: boolean;
  lines: FinalPayLine[];
}

/** The label the database writes on the item's adjustment row(s). */
export function finalPayLabel(
  type: FinalPayItemType,
  days: number | null,
  part: "whole" | "exempt" | "taxable",
): string {
  const base =
    type === "leave_in_lieu"
      ? `Pay in lieu of untaken leave, ${days} ${days === 1 ? "day" : "days"}`
      : type === "notice_in_lieu"
        ? `Pay in lieu of notice, ${days} ${days === 1 ? "day" : "days"}`
        : FINAL_PAY_ITEMS[type].label;
  return part === "whole" ? base : `${base}, ${part} part`;
}

/** Slice 3.3: what HR is told about leave taken before it was earned, or null when there is none. */
export function borrowedLeaveText(
  prefill: Pick<FinalPayPrefill, "leave" | "basicMonthlyKobo" | "annualWorkingDays">,
): string | null {
  const days = prefill.leave?.borrowedDays ?? 0;
  if (days <= 0) return null;
  const value =
    prefill.basicMonthlyKobo === null
      ? ""
      : `, worth ${formatNaira(leaveInLieuAmount(days, prefill.basicMonthlyKobo, prefill.annualWorkingDays))} of basic pay`;
  return `${days} ${days === 1 ? "day" : "days"} taken before being earned${value}. Nothing is deducted by itself: recovering it needs a recorded written agreement.`;
}

/** Works out an item as the database will store it (see the file header). */
export function planFinalPayItem(prefill: FinalPayPrefill, input: FinalPayItemInput): FinalPayPlan {
  const rule = FINAL_PAY_ITEMS[input.type];
  if (rule.byDays && (input.days === null || input.days <= 0)) {
    throw new RangeError("days are needed for this item");
  }
  const computedKobo = rule.byDays ? finalPayDaysAmount(input.type, input.days!, prefill) : null;
  const daysChanged =
    input.type === "leave_in_lieu" && (prefill.leave === null || input.days !== prefill.leave.days);
  const amountChanged = rule.byDays && (computedKobo === null || input.amountKobo !== computedKobo);
  const exempt = usesExemption(input.type, input.partOfSettlement);
  const split = exempt
    ? lossOfOfficeSplit(input.amountKobo, prefill.exemptCapKobo, prefill.exemptUsedKobo)
    : { exemptKobo: 0n, taxableKobo: input.amountKobo };
  const lines: FinalPayLine[] = [];
  if (!exempt) {
    lines.push({
      label: finalPayLabel(input.type, input.days, "whole"),
      amountKobo: input.amountKobo,
      taxable: true,
      pensionable: false,
    });
  } else {
    if (split.exemptKobo > 0n) {
      lines.push({
        label: finalPayLabel(input.type, input.days, "exempt"),
        amountKobo: split.exemptKobo,
        taxable: false,
        pensionable: false,
      });
    }
    if (split.taxableKobo > 0n) {
      lines.push({
        label: finalPayLabel(input.type, input.days, "taxable"),
        amountKobo: split.taxableKobo,
        taxable: true,
        pensionable: false,
      });
    }
  }
  return {
    computedKobo,
    exemptKobo: split.exemptKobo,
    taxableKobo: split.taxableKobo,
    needsChangeReason: daysChanged || amountChanged,
    lines,
  };
}

/**
 * The pre-filled amount of a leave or notice item: leave on the annual working days, notice on the
 * divisor; null without a monthly basic.
 */
export function finalPayDaysAmount(
  type: FinalPayItemType,
  days: number,
  prefill: Pick<FinalPayPrefill, "basicMonthlyKobo" | "divisorDays" | "annualWorkingDays">,
): Kobo | null {
  if (prefill.basicMonthlyKobo === null) return null;
  return type === "leave_in_lieu"
    ? leaveInLieuAmount(days, prefill.basicMonthlyKobo, prefill.annualWorkingDays)
    : basicDaysAmount(days, prefill.basicMonthlyKobo, prefill.divisorDays);
}

/**
 * The daily figure an item's days are paid at, for the form: notice "₦3,000 a day (basic ₦60,000
 * ÷ 20 days)"; leave "about ₦2,769.23 a day (basic ₦60,000 × 12 ÷ 260 working days)". Null
 * without a monthly basic.
 */
export function basicDailyRateText(
  prefill: FinalPayPrefill,
  type: FinalPayItemType = "notice_in_lieu",
): string | null {
  if (prefill.basicMonthlyKobo === null) return null;
  if (type === "leave_in_lieu") {
    const yearly = prefill.basicMonthlyKobo * 12n;
    const awd = BigInt(prefill.annualWorkingDays);
    const exact = yearly % awd === 0n;
    return `${exact ? "" : "about "}${formatNaira(roundHalfUp(yearly, awd))} a day (basic ${formatNaira(prefill.basicMonthlyKobo)} × 12 ÷ ${prefill.annualWorkingDays} working days)`;
  }
  // Display only: the amount is days × basic ÷ divisor, rounded once, so the daily figure here
  // is shown as about when it isn't whole kobo.
  const exact = prefill.basicMonthlyKobo % BigInt(prefill.divisorDays) === 0n;
  const daily = roundHalfUp(prefill.basicMonthlyKobo, BigInt(prefill.divisorDays)); // half up
  return `${exact ? "" : "about "}${formatNaira(daily)} a day (basic ${formatNaira(prefill.basicMonthlyKobo)} ÷ ${prefill.divisorDays} days)`;
}
