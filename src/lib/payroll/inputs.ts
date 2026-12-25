/**
 * Pay inputs (slice 5.1, docs/PHASE_5.md "Inputs (5.1)"): the Zod parse of what
 * `public.payroll_inputs` returns, and the rostered-day calendar the earnings stage counts on.
 * Pure and isomorphic.
 *
 * Amounts arrive as strings of whole kobo and become `bigint` here; minutes and days are
 * integers. Nothing here carries a personal number: the database sends whether a TIN and an RSA
 * PIN are on file, never the numbers.
 */

import { z } from "zod";

import { addDays } from "@/lib/dates";
import { countLeaveDays, isoWeekday, spanDays } from "@/lib/leave/days";
import { toKobo, type Kobo } from "@/lib/money";

const isoDate = z.iso.date();
const minutes = z.number().int().min(0).max(1440);
const workDays = z.array(z.number().int().min(1).max(7));

const koboText = z
  .string()
  .regex(/^\d+$/, "Expected whole kobo")
  .transform((value): Kobo => toKobo(value));
const optionalKobo = koboText.nullable();

const payRateSchema = z
  .object({
    id: z.uuid(),
    pay_type: z.enum(["monthly", "daily", "hourly"]),
    currency: z.literal("NGN"),
    basic_kobo: optionalKobo,
    housing_kobo: optionalKobo,
    transport_kobo: optionalKobo,
    other_allowances_kobo: optionalKobo,
    daily_rate_kobo: optionalKobo,
    hourly_rate_kobo: optionalKobo,
    effective_from: isoDate,
    effective_to: isoDate.nullable(),
    // Slice 3.6: named allowances on a monthly version; only on a version that has some.
    items: z
      .array(
        z.object({
          id: z.uuid(),
          name: z.string().min(1).max(40),
          amount_kobo: koboText,
          pensionable: z.boolean(),
        }),
      )
      .optional(),
  })
  .transform((r) => ({
    ...(r.items
      ? {
          items: r.items.map((i) => ({
            id: i.id,
            name: i.name,
            amount: i.amount_kobo,
            pensionable: i.pensionable,
          })),
        }
      : {}),
    id: r.id,
    payType: r.pay_type,
    basic: r.basic_kobo ?? 0n,
    housing: r.housing_kobo ?? 0n,
    transport: r.transport_kobo ?? 0n,
    otherAllowances: r.other_allowances_kobo ?? 0n,
    dailyRate: r.daily_rate_kobo ?? 0n,
    hourlyRate: r.hourly_rate_kobo ?? 0n,
    effectiveFrom: r.effective_from,
    effectiveTo: r.effective_to,
  }));

const lineSchema = z
  .object({
    id: z.uuid(),
    work_date: isoDate,
    worked_minutes: minutes,
    ot_minutes: minutes,
    has_shift: z.boolean(),
    project_id: z.uuid().nullable(),
  })
  .transform((l) => ({
    id: l.id,
    workDate: l.work_date,
    workedMinutes: l.worked_minutes,
    otMinutes: l.ot_minutes,
    hasShift: l.has_shift,
    projectId: l.project_id,
  }));

const arrearsSchema = z
  .object({
    id: z.uuid(),
    work_date: isoDate,
    worked_minutes: minutes,
    ot_minutes: minutes,
    has_shift: z.boolean(),
    project_id: z.uuid().nullable(),
    period_start: isoDate,
    week_shift_rank: z.number().int().min(0).max(7),
    week_shift_days: z.number().int().min(0).max(7),
    week_off_days_paid: z.number().int().min(0).max(7),
  })
  .transform((l) => ({
    id: l.id,
    workDate: l.work_date,
    workedMinutes: l.worked_minutes,
    otMinutes: l.ot_minutes,
    hasShift: l.has_shift,
    projectId: l.project_id,
    periodStart: l.period_start,
    weekShiftRank: l.week_shift_rank,
    weekShiftDays: l.week_shift_days,
    weekOffDaysPaid: l.week_off_days_paid,
  }));

const leaveSchema = z
  .object({
    request_id: z.uuid(),
    type_code: z.string().min(1).max(40),
    counting: z.enum(["working_days", "calendar_days"]),
    start_date: isoDate,
    end_date: isoDate,
    pay_percent: z.number().int().min(0).max(100).nullable(),
    pay_below_service: z.boolean().nullable(),
    // Slice 3.3: only on a half day.
    half: z.boolean().optional(),
  })
  .transform((q) => ({
    ...(q.half ? { half: true } : {}),
    requestId: q.request_id,
    typeCode: q.type_code,
    counting: q.counting,
    startDate: q.start_date,
    endDate: q.end_date,
    payPercent: q.pay_percent,
    payBelowService: q.pay_below_service,
  }));

/** Days of one kind for one worker, both ends included. */
export interface DayRange {
  from: string;
  to: string;
}

/**
 * Slice 12.7: days a worker is mapped to one of the company's own premises whose working days
 * follow the rota, and their last rostered day there (none: never rostered there).
 */
export interface RotaRange extends DayRange {
  siteId: string;
  lastRostered: string | null;
  /** They have been on the rota, but nothing was planned for them in this whole pay cycle. */
  nothingPlanned?: boolean;
}

export interface OfficeCalendar {
  /** Days at the company's own premises (or not clocking in) counted on the usual days. */
  officeDays: DayRange[];
  /** Days there counted on the rota: up to the last rostered day, as for client-site staff. */
  rotaDays: DayRange[];
  /** Days there after the last rostered day: counted on the usual days, with a warning. */
  rotaEndedDays: DayRange[];
  /** Days there in a cycle with nothing planned for them: the usual days, with a warning. */
  rotaUnplannedDays: DayRange[];
  /** Days there for someone never on that rota: the usual days, unless they moved (`withMoves`). */
  rotaNeverDays: DayRange[];
}

/**
 * Slice 12.7: someone who moves between a place on the rota and another place whose shifts decide
 * within a week of a pay cycle's end: their first shift after that end, with no usual-days place
 * in between. Null: none within the week.
 */
export interface RosteredNext {
  after: string;
  date: string | null;
}

/** `ranges` without the days in `cut`, in order. */
function withoutDays(ranges: readonly DayRange[], cut: readonly DayRange[]): DayRange[] {
  let left = ranges.map((r) => ({ from: r.from, to: r.to }));
  for (const c of cut) {
    left = left.flatMap((r) => {
      if (c.to < r.from || c.from > r.to) return [r];
      return [
        ...(r.from < c.from ? [{ from: r.from, to: addDays(c.from, -1) }] : []),
        ...(r.to > c.to ? [{ from: addDays(c.to, 1), to: r.to }] : []),
      ];
    });
  }
  return left;
}

/**
 * Which days at the company's own premises count on the rota and which on the usual days (slice
 * 12.7). Someone who doesn't clock in (12.9) is always on their usual days. With no rota ranges
 * the office days come back as they were.
 */
export function officeCalendar(
  officeDays: readonly DayRange[],
  attendanceOff: readonly DayRange[],
  rota: readonly RotaRange[],
): OfficeCalendar {
  const rotaDays: DayRange[] = [];
  const rotaEndedDays: DayRange[] = [];
  const rotaUnplannedDays: DayRange[] = [];
  const rotaNeverDays: DayRange[] = [];
  for (const r of rota) {
    if (r.lastRostered === null) {
      rotaNeverDays.push({ from: r.from, to: r.to });
      continue;
    }
    if (r.nothingPlanned) {
      rotaUnplannedDays.push({ from: r.from, to: r.to });
      continue;
    }
    const to = r.lastRostered < r.to ? r.lastRostered : r.to;
    if (r.from <= to) rotaDays.push({ from: r.from, to });
    if (to < r.to) {
      rotaEndedDays.push({ from: to < r.from ? r.from : addDays(to, 1), to: r.to });
    }
  }
  return {
    officeDays: [...withoutDays(officeDays, rotaDays), ...attendanceOff],
    rotaDays: withoutDays(rotaDays, attendanceOff),
    rotaEndedDays: withoutDays(rotaEndedDays, attendanceOff),
    rotaUnplannedDays: withoutDays(rotaUnplannedDays, attendanceOff),
    rotaNeverDays: withoutDays(rotaNeverDays, attendanceOff),
  };
}

/**
 * A worker's office, rota and don't-clock-in days. Slice 12.9: a day they don't clock in has no
 * roster either, so it counts as an office day does: the usual days are the working days, and the
 * monthly salary is paid for them. `ownPremisesDays` is every such day whatever decides it: the
 * rotation deduction never applies there (slice 12.7 keeps the two lists apart on purpose).
 */
export function officeFields(
  officeDays: readonly DayRange[],
  attendanceOff: readonly DayRange[],
  rotaRanges: readonly RotaRange[],
) {
  return {
    ...officeCalendar(officeDays, attendanceOff, rotaRanges),
    ownPremisesDays: [...officeDays, ...attendanceOff],
    siteOfficeDays: [...officeDays],
    attendanceOff: [...attendanceOff],
    rotaRanges: [...rotaRanges],
  };
}

/**
 * Slice 12.10: a day of approved leave with no shift, as the leave rule judged it
 * (src/lib/leave/no-shift.ts and its SQL twin). `applies`: the rule decides this day (its pay cycle
 * starts on or after the company's start date, or someone answered it); else it only warns.
 */
const noShiftJudged = {
  how: z.enum(["answer", "rotation", "weekly", "usual", "unclear"]),
  working: z.boolean(),
  applies: z.boolean(),
};
export const noShiftSchema = z.object({
  date: isoDate,
  ...noShiftJudged,
  /** On an answered day: what the rule says without the answer. */
  instead: z.object(noShiftJudged).optional(),
});

export const rosteredNextSchema = z.array(z.object({ after: isoDate, date: isoDate.nullable() }));

/** Slice 12.7's days on the rota, as the payroll read sends them. */
export const rotaRangeSchema = z
  .object({
    site_id: z.uuid(),
    from: isoDate,
    to: isoDate,
    last_rostered: isoDate.nullable(),
    nothing_planned: z.boolean().optional(),
  })
  .transform((r): RotaRange => ({
    siteId: r.site_id,
    from: r.from,
    to: r.to,
    lastRostered: r.last_rostered,
    ...(r.nothing_planned ? { nothingPlanned: true } : {}),
  }));

export type LeaveNoShiftInput = z.output<typeof noShiftSchema>;

const signedKobo = z
  .string()
  .regex(/^-?\d+$/, "Expected whole kobo")
  .transform((value): Kobo => BigInt(value));

/**
 * Slice 12.10: another approved leave of the same person in a cycle already paid. `late`: approved
 * after that cycle's run, so its days with no shift join the cycle's working days. `takenKobo`: what
 * posted payslips took for it, null while nothing has.
 */
const otherLeaveSchema = z
  .object({
    request_id: z.uuid(),
    late: z.boolean(),
    counting: z.enum(["working_days", "calendar_days"]),
    pay_percent: z.number().int().min(0).max(100).nullable(),
    pay_below_service: z.boolean().nullable(),
    from: isoDate,
    to: isoDate,
    taken_kobo: signedKobo.nullable(),
    leave_no_shift: z.array(noShiftSchema),
    half: z.boolean().optional(),
  })
  .transform((q) => ({
    ...(q.half ? { half: true } : {}),
    requestId: q.request_id,
    late: q.late,
    counting: q.counting,
    payPercent: q.pay_percent,
    payBelowService: q.pay_below_service,
    from: q.from,
    to: q.to,
    takenKobo: q.taken_kobo,
    leaveNoShift: q.leave_no_shift,
  }));

/**
 * What `public.answer_leave_days` says an answer would make of one person's inputs on a run (slice
 * 12.10): their cycle's days with no shift, and those of leave being taken back from paid cycles.
 */
export const leaveAnswerEffectSchema = z.object({
  leave_no_shift: z.array(noShiftSchema),
  /** Slice 12.7: where the rota decides, how far it does once the answer counts. */
  rota_days: z.array(rotaRangeSchema).optional(),
  arrears: z.array(
    z.object({
      request_id: z.uuid(),
      period_start: isoDate,
      leave_no_shift: z.array(noShiftSchema).optional(),
      others: z.array(otherLeaveSchema).optional(),
      rostered_to: isoDate.nullable().optional(),
    }),
  ),
});
export type LeaveAnswerEffect = z.output<typeof leaveAnswerEffectSchema>;

const workerSchema = z
  .object({
    worker_id: z.uuid(),
    employment_type: z.enum(["permanent", "contract", "casual", "daily"]),
    start_date: isoDate,
    end_date: isoDate.nullable(),
    status: z.string(),
    usual_work_days: workDays.nullable(),
    statutory: z.object({
      tax_state: z.string().nullable(),
      pfa_name: z.string().nullable(),
      nhf_opt_in: z.boolean(),
      annual_rent_declared_kobo: optionalKobo,
      has_tin: z.boolean(),
      has_rsa_pin: z.boolean(),
    }),
    pay_rates: z.array(payRateSchema),
    shifts: z.array(z.object({ date: isoDate, on_leave: z.boolean() })),
    last_rostered: isoDate.nullable(),
    lines: z.array(lineSchema),
    arrears: z.array(arrearsSchema),
    no_show_dates: z.array(isoDate),
    open_line_count: z.number().int().min(0),
    leave: z.array(leaveSchema),
    // Slice 6.11 (money review H1-b): the days the worker's site of record is an office.
    office_days: z.array(z.object({ from: isoDate, to: isoDate })).optional(),
    // Slice 12.9: the days they don't clock in; only on someone who has some.
    attendance_off: z.array(z.object({ from: isoDate, to: isoDate })).optional(),
    // Slice 12.7: days at the company's own premises where the rota decides the working days; only
    // on someone who has some.
    rota_days: z.array(rotaRangeSchema).optional(),
    rostered_next: rosteredNextSchema.optional(),
    // Slice 6.11 (money review H1-a): shifts in the posted periods arrears days come from.
    arrears_shifts: z.array(z.object({ date: isoDate, on_leave: z.boolean() })).optional(),
    // Slice 12.10: approved leave days with no shift; only on someone who has some.
    leave_no_shift: z.array(noShiftSchema).optional(),
  })
  .transform((w) => ({
    ...officeFields(w.office_days ?? [], w.attendance_off ?? [], w.rota_days ?? []),
    workerId: w.worker_id,
    employmentType: w.employment_type,
    startDate: w.start_date,
    endDate: w.end_date,
    status: w.status,
    usualWorkDays: w.usual_work_days,
    statutory: {
      taxState: w.statutory.tax_state,
      pfaName: w.statutory.pfa_name,
      nhfOptIn: w.statutory.nhf_opt_in,
      annualRentKobo: w.statutory.annual_rent_declared_kobo ?? 0n,
      hasTin: w.statutory.has_tin,
      hasRsaPin: w.statutory.has_rsa_pin,
    },
    payRates: w.pay_rates,
    shifts: w.shifts.map((s) => ({ date: s.date, onLeave: s.on_leave })),
    lastRostered: w.last_rostered,
    lines: w.lines,
    arrears: w.arrears,
    noShowDates: w.no_show_dates,
    openLineCount: w.open_line_count,
    leave: w.leave,
    arrearsShifts: (w.arrears_shifts ?? []).map((s) => ({ date: s.date, onLeave: s.on_leave })),
    leaveNoShift: w.leave_no_shift ?? [],
    rosteredNext: w.rostered_next ?? [],
  }));

export const payrollInputsSchema = z
  .object({
    version: z.literal(1),
    organisation: z.object({
      pay_cycle_start_day: z.number().int().min(1).max(28),
      pay_day: z.number().int().min(1).max(31),
      standard_shift_minutes: z.number().int().min(1).max(1440),
      hourly_rate_divisor_days: z.number().int().min(1).max(31),
      work_days_per_week: z.number().int().min(1).max(7),
      default_work_days: workDays,
      shifts_enabled: z.boolean(),
    }),
    period: z.object({ start: isoDate, end: isoDate, pay_date: isoDate }),
    holidays: z.array(isoDate),
    workers: z.array(workerSchema),
    // Slice 12.4: people paid outside Metalira in this cycle, present only when there are any. They
    // are never in `workers`.
    excluded: z
      .array(z.object({ worker_id: z.uuid(), exclusion_id: z.uuid(), since: isoDate }))
      .optional(),
  })
  .transform((x) => ({
    organisation: {
      payCycleStartDay: x.organisation.pay_cycle_start_day,
      payDay: x.organisation.pay_day,
      standardShiftMinutes: x.organisation.standard_shift_minutes,
      hourlyRateDivisorDays: x.organisation.hourly_rate_divisor_days,
      workDaysPerWeek: x.organisation.work_days_per_week,
      defaultWorkDays: x.organisation.default_work_days,
      shiftsEnabled: x.organisation.shifts_enabled,
    },
    period: { start: x.period.start, end: x.period.end, payDate: x.period.pay_date },
    holidays: x.holidays,
    workers: x.workers,
    notPaidHere: (x.excluded ?? []).map((e) => e.worker_id),
  }));

export type PayrollInputs = z.output<typeof payrollInputsSchema>;
export type WorkerPayInputs = PayrollInputs["workers"][number];
export type PayRateInput = WorkerPayInputs["payRates"][number];
export type TimesheetDayInput = WorkerPayInputs["lines"][number];
export type ArrearsDayInput = WorkerPayInputs["arrears"][number];
export type LeaveInput = WorkerPayInputs["leave"][number];

// ---------------------------------------------------------------------------
// Leave corrections (slice 5.7c): `public.payroll_leave_corrections`
// ---------------------------------------------------------------------------

const leaveArrearsSchema = z
  .object({
    request_id: z.uuid(),
    type_code: z.string().min(1).max(40),
    counting: z.enum(["working_days", "calendar_days"]),
    pay_percent: z.number().int().min(0).max(100).nullable(),
    pay_below_service: z.boolean().nullable(),
    period_start: isoDate,
    period_end: isoDate,
    from: isoDate,
    to: isoDate,
    rostered_days: z.number().int().min(0).max(62),
    shifts: z.array(z.object({ date: isoDate, on_leave: z.boolean() })),
    // Slice 12.10: this leave's days with no shift, and how far the roster went when that period
    // was approved. Only for a period the leave rule decides, or with days to ask about.
    leave_no_shift: z.array(noShiftSchema).optional(),
    rostered_to: isoDate.nullable().optional(),
    others: z.array(otherLeaveSchema).optional(),
    // Slice 12.8: only when a missed-worker or final-pay run paid that period: its own pay date.
    pay_date: isoDate.optional(),
    // Slice 12.8c: a final-pay run paid it.
    final_pay: z.boolean().optional(),
    // And an approved run has already said that nothing here can take it.
    asked: z.boolean().optional(),
    half: z.boolean().optional(),
  })
  .transform((q) => ({
    ...(q.half ? { half: true } : {}),
    requestId: q.request_id,
    typeCode: q.type_code,
    counting: q.counting,
    payPercent: q.pay_percent,
    payBelowService: q.pay_below_service,
    periodStart: q.period_start,
    periodEnd: q.period_end,
    from: q.from,
    to: q.to,
    rosteredDays: q.rostered_days,
    shifts: q.shifts.map((s) => ({ date: s.date, onLeave: s.on_leave })),
    ...(q.leave_no_shift ? { leaveNoShift: q.leave_no_shift } : {}),
    ...(q.rostered_to ? { rosteredTo: q.rostered_to } : {}),
    ...(q.others ? { others: q.others } : {}),
    ...(q.pay_date ? { payDate: q.pay_date } : {}),
    ...(q.final_pay ? { finalPay: true } : {}),
    ...(q.asked ? { asked: true } : {}),
  }));

/**
 * Slice 12.10: a paid cycle with leave already taken back and other leave approved late since. All of
 * it, so the engine can say when more was taken than the pay for those days. `toldKobo`: what earlier
 * approved runs already warned of.
 */
const leaveCycleSchema = z
  .object({
    period_start: isoDate,
    period_end: isoDate,
    rostered_days: z.number().int().min(0).max(62),
    shifts: z.array(z.object({ date: isoDate, on_leave: z.boolean() })),
    rostered_to: isoDate.nullable().optional(),
    told_kobo: signedKobo,
    after_tax: z.boolean(),
    others: z.array(otherLeaveSchema),
  })
  .transform((c) => ({
    periodStart: c.period_start,
    periodEnd: c.period_end,
    rosteredDays: c.rostered_days,
    shifts: c.shifts.map((s) => ({ date: s.date, onLeave: s.on_leave })),
    ...(c.rostered_to ? { rosteredTo: c.rostered_to } : {}),
    toldKobo: c.told_kobo,
    /** All of it was taken after tax, so it never lowered the pension base. */
    afterTax: c.after_tax,
    leave: c.others,
  }));

const leaveRefundSchema = z
  .object({
    request_id: z.uuid(),
    from: isoDate,
    to: isoDate,
    period_start: isoDate,
    period_end: isoDate,
    lines: z
      .array(
        z.object({
          code: z.enum(["leave_deduction", "leave_arrears"]).default("leave_deduction"),
          label: z.string().min(1).max(300),
          amount_kobo: signedKobo,
          /** An after-tax arrears line's full amount, taken plus carried (its refund). */
          wanted_kobo: signedKobo.nullable().optional(),
          /** Slice 5.9a: a pre-tax leave deduction's rest carried after tax (refunded after tax). */
          carried_kobo: signedKobo.nullable().optional(),
          pensionable: z.boolean(),
          taxable: z.boolean(),
        }),
      )
      .min(1),
  })
  .transform((r) => ({
    requestId: r.request_id,
    from: r.from,
    to: r.to,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    lines: r.lines.map((l) => ({
      code: l.code,
      label: l.label,
      wantedKobo: l.wanted_kobo ?? null,
      ...(l.carried_kobo != null ? { carriedKobo: l.carried_kobo } : {}),
      amountKobo: l.amount_kobo,
      pensionable: l.pensionable,
      taxable: l.taxable,
    })),
  }));

/**
 * Slice 12.8c: late leave of a cycle a missed-worker or final-pay run paid, for HR to check by hand.
 * `older`: decided before payroll took such leave back by itself, so it never does. `corrected`:
 * someone added a deduction that corrects that very payslip.
 */
const leaveByHandSchema = z
  .object({
    request_id: z.uuid(),
    period_start: isoDate,
    period_end: isoDate,
    from: isoDate,
    to: isoDate,
    older: z.boolean(),
    corrected: z.boolean(),
    /** All of it, and the cycles ("from/to") of the runs it is on. */
    correction_kobo: signedKobo.optional(),
    correction_runs: z.array(z.string()).optional(),
  })
  .transform((h) => ({
    requestId: h.request_id,
    periodStart: h.period_start,
    periodEnd: h.period_end,
    from: h.from,
    to: h.to,
    older: h.older,
    corrected: h.corrected,
    correctionKobo: h.correction_kobo ?? null,
    correctionRuns: h.correction_runs ?? [],
  }));

export const leaveCorrectionsSchema = z
  .object({
    version: z.literal(1),
    period: z.object({ start: isoDate, end: isoDate }),
    workers: z.array(
      z.object({
        worker_id: z.uuid(),
        leave_arrears: z.array(leaveArrearsSchema),
        leave_refunds: z.array(leaveRefundSchema),
        leave_cycles: z.array(leaveCycleSchema).optional(),
        leave_by_hand: z.array(leaveByHandSchema).optional(),
      }),
    ),
  })
  .transform((x) => ({
    period: x.period,
    byWorker: new Map(
      x.workers.map((w) => [
        w.worker_id,
        {
          leaveArrears: w.leave_arrears,
          leaveRefunds: w.leave_refunds,
          ...(w.leave_cycles ? { leaveCycles: w.leave_cycles } : {}),
          ...(w.leave_by_hand ? { leaveByHand: w.leave_by_hand } : {}),
        },
      ]),
    ),
  }));

export type LeaveCorrections = z.output<typeof leaveCorrectionsSchema>;
export type LeaveArrearsInput = z.output<typeof leaveArrearsSchema>;
export type LeaveCycleInput = z.output<typeof leaveCycleSchema>;
export type LeaveByHand = z.output<typeof leaveByHandSchema>;
export type LeaveRefundInput = z.output<typeof leaveRefundSchema>;

/** Parses `public.payroll_leave_corrections`'s jsonb; throws a ZodError when the shape is wrong. */
export function parseLeaveCorrections(raw: unknown): LeaveCorrections {
  return leaveCorrectionsSchema.parse(raw);
}

export interface PayPeriod {
  start: string;
  end: string;
  payDate: string;
}

/** Parses `public.payroll_inputs`'s jsonb; throws a ZodError when the shape is wrong. */
export function parsePayrollInputs(raw: unknown): PayrollInputs {
  return payrollInputsSchema.parse(raw);
}

export interface CalendarDay {
  date: string;
  /** A rostered working day by the 4.4 rule (see `rosteredCalendar`). */
  working: boolean;
  /** Inside the worker's employment (start date to end date). */
  employed: boolean;
}

export interface CalendarInput {
  startDate: string;
  endDate: string | null;
  usualWorkDays: readonly number[] | null;
  shifts: readonly { date: string; onLeave: boolean }[];
  lastRostered: string | null;
  /**
   * Slice 6.11 (money review H1-b): days whose site of record is an office. Their working days
   * are the usual days (the worker's, else the company's): client shifts and the last rostered
   * day don't count there, so one stray client shift never turns office weekdays into off days.
   */
  officeDays?: readonly { from: string; to: string }[];
  /**
   * Slice 12.7: days at the company's own premises where the rota decides, up to the last rostered
   * day there. A day with a shift (or one approved leave removed) is a working day, a day without
   * one is an off day, as at a client's site. `officeDays` wins where both hold a day.
   */
  rotaDays?: readonly DayRange[];
  /** Slice 12.7: a cycle there with nothing planned, where the usual days decide leave days too. */
  rotaUnplannedDays?: readonly DayRange[];
  /** Slice 12.7: days there after the rota's last day, and of someone never on that rota. */
  rotaEndedDays?: readonly DayRange[];
  rotaNeverDays?: readonly DayRange[];
  rotaRanges?: readonly RotaRange[];
  rosteredNext?: readonly RosteredNext[];
  /** Slice 12.7: days at a client's site before a move to a place on the rota (`withMoves`). */
  daysOffAtMove?: readonly DayRange[];
  /** Slice 12.7: every day at the company's own premises, whichever way it counts. */
  ownPremisesDays?: readonly DayRange[];
  /**
   * Slice 12.10: approved leave days with no shift, as the leave rule judged them. A day it decides
   * is a working day or a day off as it says, exactly as if the roster had been planned first.
   */
  leaveNoShift?: readonly LeaveNoShiftInput[];
}

/**
 * How far the roster decides: the last shift, or a later leave day the rule decides (slice 12.10).
 * The rule only speaks of days after the last shift when the leave follows straight on from it, so the
 * days between the two were days off. An answer the rule would say nothing about without (the roster was
 * cut back since) decides its own day only.
 */
function rosteredTo(worker: CalendarInput): string | null {
  if (worker.lastRostered === null) return null;
  const alone = new Set(
    (worker.leaveNoShift ?? []).filter((d) => d.how === "answer" && !d.instead).map((d) => d.date),
  );
  return (
    [...leaveRuleDays(worker).keys()]
      // Slice 12.7: a place on the rota has its own last day (`rotaDays`).
      .filter((d) => !alone.has(d) && !inDays(worker.ownPremisesDays, d))
      .reduce((m, d) => (d > m ? d : m), worker.lastRostered)
  );
}

/** The days the leave rule decides (slice 12.10), each working or not. */
export function leaveRuleDays(worker: Pick<CalendarInput, "leaveNoShift">): Map<string, boolean> {
  return new Map(
    (worker.leaveNoShift ?? [])
      .filter((d) => d.applies && d.how !== "unclear")
      .map((d) => [d.date, d.working] as const),
  );
}

/**
 * Each day of the cycle, working or off (docs/PHASE_5.md decision 4, the 4.4 counter in
 * src/lib/leave/days.ts): a day with an assigned shift, including one approved leave removed, is
 * a working day; on or before the worker's last rostered day a day without a shift is an off
 * day; after it, the worker's usual days (else the company's default days) stand in. Public
 * holidays stay working days (a monthly worker keeps full pay for an unworked rostered holiday,
 * open question 1).
 *
 * Days outside the worker's employment have no roster, so the worker's own weekly pattern stands
 * in there (`outsidePattern`): the weekdays of their shifts in complete ISO weeks of the cycle
 * they were rostered for while employed (never shifts on office days: slice HO.2), else their
 * usual days, else the company's. The full cycle's count then follows the worker's own week whether they
 * joined, left or stayed.
 */
export interface OutsidePattern {
  workDays: number[];
  /** Where the weekdays came from: the worker's shifts, their usual days, or the company's. */
  source: "roster" | "usual" | "company";
}

/**
 * The worker's own weekly pattern for days outside their employment (see `rosteredCalendar`).
 * Only complete ISO weeks count: Monday to Sunday inside the cycle, inside the employment, and on
 * or before the last rostered day, so a partial week (a joiner's first days, a leaver's last)
 * never makes a pattern of its own.
 */
/** An office day counted on the usual days (slice 6.11's `officeDays`). */
export function onOffice(worker: Pick<CalendarInput, "officeDays">, date: string): boolean {
  return inDays(worker.officeDays, date);
}

/** An office day counted on the rota (slice 12.7's `rotaDays`). */
export function onRota(
  worker: Pick<CalendarInput, "officeDays" | "rotaDays">,
  date: string,
): boolean {
  return inDays(worker.rotaDays, date) && !onOffice(worker, date);
}

/**
 * Whether the leave rule (slice 12.10) speaks for a day: not in a cycle with nothing planned at a
 * place on the rota, where the usual days decide every day (slice 12.7).
 */
export function leaveRuled(
  worker: Pick<CalendarInput, "rotaUnplannedDays">,
  date: string,
): boolean {
  return !inDays(worker.rotaUnplannedDays, date);
}

export function inDays(ranges: readonly DayRange[] | undefined, date: string): boolean {
  return (ranges ?? []).some((r) => r.from <= date && date <= r.to);
}

/** A week or more without a shift across a move is no longer a run of days off anyone can assume. */
const LONGEST_MOVE_GAP = 6;

/**
 * Slice 12.7: someone who moves between a client's site and a place on the rota (or between two
 * such places). Each part's roster goes on to their next shift at the other, so the days between are
 * days off, as when they move between two clients. A gap of a week or more, or no later shift, can't
 * be told: those days stay on the usual days and join `rotaEndedDays`, for the warning, on both
 * sides of the move. A place on the usual days (HO.2), or days they don't clock in, end the run: a
 * move to or from one counts as it always has. Everyone else comes back as they were.
 */
export function withMoves<T extends CalendarInput>(
  period: Pick<PayPeriod, "start" | "end">,
  worker: T,
): T {
  const there = [
    ...(worker.rotaDays ?? []),
    ...(worker.rotaEndedDays ?? []),
    ...(worker.rotaUnplannedDays ?? []),
    ...(worker.rotaNeverDays ?? []),
  ];
  const next = (worker.rosteredNext ?? []).find((n) => n.after === period.end);
  if (there.length === 0 && !next) return worker;

  const lastRostered = rosteredTo(worker);
  const shiftOn = new Set(worker.shifts.map((s) => s.date));
  const alone = new Set(
    (worker.leaveNoShift ?? []).filter((d) => d.how === "answer" && !d.instead).map((d) => d.date),
  );
  const ruled = leaveRuleDays(worker);
  const sites = new Set(
    (worker.rotaRanges ?? [])
      .filter((r) => r.from <= period.end && r.to >= period.start)
      .map((r) => r.siteId),
  );
  const off = { there: [] as DayRange[], client: [] as DayRange[] };
  const unsure: DayRange[] = [];
  let run = { rota: next !== undefined, moved: next !== undefined || sites.size > 1 };
  let open: { date: string; there: boolean }[] = [];
  let gaps: { days: typeof open; told: boolean }[] = [];
  // The next day their roster speaks for, going back from the end of the cycle.
  let ahead: string | null = next?.date ?? null;
  const settle = () => {
    const first = open.at(-1)?.date;
    if (first === undefined) return;
    const told = ahead !== null && spanDays(first, ahead) - 1 <= LONGEST_MOVE_GAP;
    gaps.push({ days: open, told });
    open = [];
  };
  const close = () => {
    settle();
    // Someone who only ever worked at clients, or stays at one place, keeps their days.
    for (const gap of run.rota && run.moved ? gaps : []) {
      for (const d of gap.days) {
        (gap.told ? off[d.there ? "there" : "client"] : unsure).push({ from: d.date, to: d.date });
      }
    }
    gaps = [];
    run = { rota: false, moved: sites.size > 1 };
    ahead = null;
  };
  for (let date = period.end; date >= period.start; date = addDays(date, -1)) {
    const employed =
      date >= worker.startDate && (worker.endDate === null || date <= worker.endDate);
    const here = inDays(there, date);
    if (!employed || (onOffice(worker, date) && !here)) {
      close();
      continue;
    }
    if (here) run.rota = true;
    else run.moved = true;
    const speaks =
      shiftOn.has(date) || (ruled.has(date) && !alone.has(date) && leaveRuled(worker, date));
    const decided = here
      ? onRota(worker, date)
      : (lastRostered !== null && date <= lastRostered) || inDays(worker.daysOffAtMove, date);
    if (speaks || decided) {
      settle();
      // Decided by a shift after the cycle ends: at least that far away.
      if (speaks) ahead = date;
      else ahead ??= addDays(period.end, 1);
      continue;
    }
    open.push({ date, there: here });
  }
  close();
  const cut = [...off.there];
  return {
    ...worker,
    rotaDays: [...(worker.rotaDays ?? []), ...off.there],
    officeDays: withoutDays(worker.officeDays ?? [], cut),
    rotaEndedDays: [
      ...withoutDays(withoutDays(worker.rotaEndedDays ?? [], cut), unsure),
      ...unsure.filter((d) => !inDays(worker.rotaUnplannedDays, d.from)),
    ],
    rotaUnplannedDays: withoutDays(worker.rotaUnplannedDays ?? [], cut),
    rotaNeverDays: withoutDays(worker.rotaNeverDays ?? [], [...cut, ...unsure]),
    daysOffAtMove: [...(worker.daysOffAtMove ?? []), ...off.client],
  };
}

export function outsidePattern(
  period: Pick<PayPeriod, "start" | "end">,
  person: CalendarInput,
  defaultWorkDays: readonly number[],
): OutsidePattern {
  const worker = withMoves(period, person);
  const pattern = new Set<number>();
  // Slice 12.7: a rota at the company's own premises counts as a client's does.
  const lastRostered = rosteredTo(worker);
  if (lastRostered !== null || (worker.rotaDays ?? []).length > 0) {
    // Slice 12.10: a leave day the rule counts stands for the shift the roster couldn't hold.
    const ruled = [...leaveRuleDays(worker)];
    const shifts = [
      ...worker.shifts,
      ...ruled.filter(([, working]) => working).map(([date]) => ({ date })),
    ];
    const span = spanDays(period.start, period.end);
    for (let i = 0; i < span; i += 1) {
      const monday = addDays(period.start, i);
      if (isoWeekday(monday) !== 1) continue;
      const sunday = addDays(monday, 6);
      const complete =
        sunday <= period.end &&
        monday >= worker.startDate &&
        (worker.endDate === null || sunday <= worker.endDate) &&
        ((lastRostered !== null && sunday <= lastRostered) ||
          onRota(worker, sunday) ||
          inDays(worker.daysOffAtMove, sunday)) &&
        // Slice 12.7: a week partly on the usual days says nothing of their own.
        !(worker.rotaEndedDays ?? []).some((r) => r.from <= sunday && r.to >= monday);
      if (!complete) continue;
      for (const s of shifts) {
        // Slice HO.2 (money review H1): an office day's calendar is the usual days (owner
        // decision 7), so office shifts never set the pattern either. Rostering an office
        // worker leaves their joiner or leaver proration as it was without a roster.
        if (s.date >= monday && s.date <= sunday && !onOffice(worker, s.date)) {
          pattern.add(isoWeekday(s.date));
        }
      }
    }
  }
  if (pattern.size > 0) {
    return { workDays: [...pattern].sort((a, b) => a - b), source: "roster" };
  }
  if (worker.usualWorkDays) return { workDays: [...worker.usualWorkDays], source: "usual" };
  return { workDays: [...defaultWorkDays], source: "company" };
}

export function rosteredCalendar(
  period: Pick<PayPeriod, "start" | "end">,
  person: CalendarInput,
  defaultWorkDays: readonly number[],
): CalendarDay[] {
  const worker = withMoves(period, person);
  const days = spanDays(period.start, period.end);
  const usual = worker.usualWorkDays ?? defaultWorkDays;
  const outside = outsidePattern(period, worker, defaultWorkDays).workDays;
  const shifts = worker.shifts.map((s) => ({ date: s.date, site: "" }));
  const shiftOn = new Set(worker.shifts.map((s) => s.date));
  const holidays = new Set<string>();
  const ruled = leaveRuleDays(worker);
  const lastRostered = rosteredTo(worker);
  const out: CalendarDay[] = [];
  for (let i = 0; i < days; i += 1) {
    const date = addDays(period.start, i);
    const employed =
      date >= worker.startDate && (worker.endDate === null || date <= worker.endDate);
    const atOffice = employed && onOffice(worker, date);
    // Slice 12.7: the rota decides, as at a client's site up to the last rostered day.
    if (employed && onRota(worker, date)) {
      out.push({ date, working: ruled.get(date) ?? shiftOn.has(date), employed });
      continue;
    }
    // A leave day after the last shift there that the leave rule or payroll's answer decides.
    const byRule = employed && leaveRuled(worker, date) ? ruled.get(date) : undefined;
    if (atOffice && byRule === undefined) {
      const working =
        countLeaveDays(date, date, "working_days", {
          workDays: usual,
          lastRostered: null,
          holidays,
          shifts: [],
        }).days === 1;
      out.push({ date, working, employed });
      continue;
    }
    if (byRule !== undefined) {
      out.push({ date, working: byRule, employed });
      continue;
    }
    if (employed && inDays(worker.daysOffAtMove, date)) {
      out.push({ date, working: false, employed });
      continue;
    }
    const working =
      countLeaveDays(date, date, "working_days", {
        workDays: employed ? usual : outside,
        lastRostered: employed ? lastRostered : null,
        holidays,
        shifts: employed ? shifts : [],
      }).days === 1;
    out.push({ date, working, employed });
  }
  return out;
}

/**
 * Slice L2.19 (owner decision 13, 3 Dec 2026): `public.payroll_rotation_days`'s jsonb, each
 * rotation worker's rotation days in the cycle and the rostered client days decided as not worked
 * (absent) or not decided yet (open). Keyed by worker; throws a ZodError when the shape is wrong.
 */
const rotationDaysSchema = z.object({
  version: z.literal(1),
  period: z.object({ start: isoDate, end: isoDate }),
  // The contract clause in force on the cycle's first day (employment lawyer, 4 Dec 2026).
  clause_confirmed: z.boolean(),
  workers: z
    .array(
      z.object({
        worker_id: z.string().min(1),
        // Empty for a worker listed only for a day a posted run deducted (review L-a, L-b).
        ranges: z.array(z.object({ rotation_id: z.uuid(), from: isoDate, to: isoDate })),
        absent_dates: z.array(isoDate),
        open_dates: z.array(isoDate),
        deducted_dates: z.array(isoDate),
        leave_refused_dates: z.array(isoDate),
      }),
    )
    .max(5000),
});

export interface RotationDays {
  ranges: { rotationId: string; from: string; to: string }[];
  absentDates: string[];
  openDates: string[];
  clauseConfirmed: boolean;
  deductedDates: string[];
  leaveRefusedDates: string[];
}

export function parseRotationDays(raw: unknown): Map<string, RotationDays> {
  const parsed = rotationDaysSchema.parse(raw);
  return new Map(
    parsed.workers.map((w) => [
      w.worker_id,
      {
        ranges: w.ranges.map((g) => ({ rotationId: g.rotation_id, from: g.from, to: g.to })),
        absentDates: w.absent_dates,
        openDates: w.open_dates,
        clauseConfirmed: parsed.clause_confirmed,
        deductedDates: w.deducted_dates,
        leaveRefusedDates: w.leave_refused_dates,
      },
    ]),
  );
}
