/**
 * Slice 3.5: a company's break, rest, shift length and overtime rules (`work_rules`, insert-only
 * dated versions). Pure and isomorphic: the settings page, the pay run, the pay estimate, the rota
 * and the timesheets all read a version through here. A company with no version behaves as before.
 */

export const BREAK_MODES = ["off", "record", "ask", "auto"] as const;
export type BreakMode = (typeof BREAK_MODES)[number];

export const BREAK_BILLING = ["on_site", "paid"] as const;
export type BreakBilling = (typeof BREAK_BILLING)[number];

export interface WorkRules {
  breakMode: BreakMode;
  breakMinutes: number;
  /** A shift of this many minutes or more needs a break. */
  breakAfterMinutes: number;
  breakPaid: boolean;
  /** Whether a client is billed the time on site, or the paid time (unpaid breaks off). */
  breakBilling: BreakBilling;
  warnRestDay: boolean;
  capDayMinutes: number | null;
  capNightMinutes: number | null;
  /** Refuse a rostered shift over the cap (otherwise only warn). */
  blockOverCap: boolean;
  /** Overtime starts after this many minutes worked in a day; null: after the rostered shift. */
  otAfterMinutes: number | null;
  /** Multipliers in basis points (10000 = 1.0x); null: as Payroll rules and holiday pay say. */
  otWeekdayBps: number | null;
  otRestDayBps: number | null;
  otHolidayBps: number | null;
}

export interface WorkRuleVersion extends WorkRules {
  id: string;
  effectiveFrom: string;
}

/** Today's behaviour: what a company with no version does. */
export const WORK_RULES_OFF: WorkRules = {
  breakMode: "off",
  breakMinutes: 60,
  breakAfterMinutes: 360,
  breakPaid: false,
  breakBilling: "on_site",
  warnRestDay: false,
  capDayMinutes: null,
  capNightMinutes: null,
  blockOverCap: false,
  otAfterMinutes: null,
  otWeekdayBps: null,
  otRestDayBps: null,
  otHolidayBps: null,
};

/** A `work_rules` row as PostgREST or the estimate's bundle gives it. */
export interface WorkRuleRow {
  id: string;
  effective_from: string;
  break_mode: string;
  break_minutes: number;
  break_after_minutes: number;
  break_paid: boolean;
  break_billing: string;
  warn_rest_day: boolean;
  cap_day_minutes: number | null;
  cap_night_minutes: number | null;
  block_over_cap: boolean;
  ot_after_minutes: number | null;
  ot_weekday_bps: number | null;
  ot_rest_day_bps: number | null;
  ot_holiday_bps: number | null;
}

export function toWorkRuleVersion(r: WorkRuleRow): WorkRuleVersion {
  return {
    id: r.id,
    effectiveFrom: r.effective_from,
    breakMode: (BREAK_MODES as readonly string[]).includes(r.break_mode)
      ? (r.break_mode as BreakMode)
      : "off",
    breakMinutes: r.break_minutes,
    breakAfterMinutes: r.break_after_minutes,
    breakPaid: r.break_paid,
    breakBilling: r.break_billing === "paid" ? "paid" : "on_site",
    warnRestDay: r.warn_rest_day,
    capDayMinutes: r.cap_day_minutes,
    capNightMinutes: r.cap_night_minutes,
    blockOverCap: r.block_over_cap,
    otAfterMinutes: r.ot_after_minutes,
    otWeekdayBps: r.ot_weekday_bps,
    otRestDayBps: r.ot_rest_day_bps,
    otHolidayBps: r.ot_holiday_bps,
  };
}

/** The version deciding `date` (versions oldest first), or null. */
export function workRulesOn(
  versions: readonly WorkRuleVersion[],
  date: string,
): WorkRuleVersion | null {
  let best: WorkRuleVersion | null = null;
  for (const v of versions) {
    if (v.effectiveFrom <= date && (best === null || v.effectiveFrom > best.effectiveFrom))
      best = v;
  }
  return best;
}

/** Whether a version changes what the pay engine pays. */
export function changesPay(v: WorkRules): boolean {
  return (
    v.otAfterMinutes !== null ||
    v.otWeekdayBps !== null ||
    v.otRestDayBps !== null ||
    v.otHolidayBps !== null
  );
}

/** The pay-policy figures a version adds for a day; empty when it changes nothing. */
export function overtimePolicyOf(v: WorkRules | null): {
  otAfterMinutes?: number;
  weekdayOvertimeBps?: number;
  restDayOvertimeBps?: number;
  holidayAbsoluteBps?: number;
} {
  if (!v) return {};
  return {
    ...(v.otAfterMinutes !== null ? { otAfterMinutes: v.otAfterMinutes } : {}),
    ...(v.otWeekdayBps !== null ? { weekdayOvertimeBps: v.otWeekdayBps } : {}),
    ...(v.otRestDayBps !== null ? { restDayOvertimeBps: v.otRestDayBps } : {}),
    ...(v.otHolidayBps !== null ? { holidayAbsoluteBps: v.otHolidayBps } : {}),
  };
}
