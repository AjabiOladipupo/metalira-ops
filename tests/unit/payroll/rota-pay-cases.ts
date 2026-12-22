/**
 * The people and rotas behind docs/examples/rota-pay-examples.md (slice 12.7), worked out by the
 * payroll engine twice: today's rule (the usual days) and with the place on the rota.
 */
import { randomUUID } from "node:crypto";

import { addDays } from "@/lib/dates";
import { isoWeekday } from "@/lib/headcount";
import { leaveDaysWithoutShift } from "@/lib/leave/no-shift";
import { parseNairaToKobo, sumKobo } from "@/lib/money";
import {
  computeEarnings,
  POLICY_DEFAULTS,
  type EarningsResult,
  type EarningsWorker,
  type PayPolicy,
} from "@/lib/payroll/earnings";
import { officeFields, type PayRateInput } from "@/lib/payroll/inputs";

export const CYCLE = { start: "2026-09-20", end: "2026-10-19" };
export const HOLIDAY = "2026-10-01"; // Independence Day, a Thursday
export const MON_FRI = [1, 2, 3, 4, 5];
export const TUE_SAT = [2, 3, 4, 5, 6];
export const WED_SUN = [3, 4, 5, 6, 7];
/** The pay cycles before and after it. */
export const BEFORE = { start: "2026-08-20", end: "2026-09-19" };
export const NEXT = { start: "2026-10-20", end: "2026-11-19" };
const SITE = "00000000-0000-4000-8000-0000000000a1";

/** The company's own rules: 8-hour days, a day's extra pay is a 20th of the month's, 5 days a week. */
export const POLICY: PayPolicy = {
  standardShiftMinutes: 480,
  hourlyRateDivisorDays: 20,
  workDaysPerWeek: 5,
  ...POLICY_DEFAULTS,
};

export const naira = (n: number) => parseNairaToKobo(String(n));

export function dates(weekdays: readonly number[], from = CYCLE.start, to = CYCLE.end): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (weekdays.includes(isoWeekday(d))) out.push(d);
  return out;
}

export function rate(payType: "monthly" | "daily" | "hourly", amount: number): PayRateInput {
  const monthly = payType === "monthly" ? naira(amount) : 0n;
  return {
    id: randomUUID(),
    payType,
    basic: (monthly * 50n) / 100n,
    housing: (monthly * 30n) / 100n,
    transport: (monthly * 20n) / 100n,
    otherAllowances: 0n,
    dailyRate: payType === "daily" ? naira(amount) : 0n,
    hourlyRate: payType === "hourly" ? naira(amount) : 0n,
    effectiveFrom: "2025-01-01",
    effectiveTo: null,
  };
}

export interface Case {
  payRate?: PayRateInput;
  /** Days with a shift on the rota. */
  rota: readonly string[];
  /** Days worked and approved, 8 hours each. */
  worked: readonly string[];
  overtimeMinutes?: number;
  startDate?: string;
  endDate?: string | null;
  /** Approved leave, both days included. */
  leave?: { from: string; to: string; payPercent: number };
  /** The part of the cycle they are based at the place whose rule changes (all of it). */
  based?: { from: string; to: string };
  holidays?: readonly string[];
  /** Their shifts in the next cycle. None: its rota isn't planned yet. */
  next?: readonly string[];
  /** Their shifts in the cycle before, when the place already followed the rota. */
  before?: readonly string[];
  /** The leave was approved before the rota was planned, so its days have no shift. */
  leaveFirst?: boolean;
  /** Payroll said which of those leave days were working days. */
  answered?: { days: readonly string[]; working: readonly string[] };
}

export const onLeave = (c: Case, d: string) =>
  c.leave !== undefined && d >= c.leave.from && d <= c.leave.to;
/** The shifts the rota really holds: none on a leave day when the leave was approved first. */
export const planned = (c: Case) => c.rota.filter((d) => !c.leaveFirst || !onLeave(c, d));

export function employee(c: Case, follows: "usual" | "rota"): EarningsWorker {
  const rota = planned(c);
  const shifts = new Set(rota);
  const based = c.based ?? { from: CYCLE.start, to: CYCLE.end };
  const there = rota.filter((d) => d >= based.from && d <= based.to);
  // Slice 12.10's rule, as the payroll read answers it where the rota decides.
  const noShift =
    follows === "rota" && c.leave
      ? leaveDaysWithoutShift({
          from: CYCLE.start,
          to: CYCLE.end,
          asked: [c.leave],
          leave: [c.leave],
          shifts: [...(c.before ?? []), ...rota, ...(c.next ?? [])],
          holidays: c.holidays ?? [],
          skip: [],
          rotationOn: [],
          rotationOff: [],
          answeredOn: c.answered?.working ?? [],
          answeredOff: (c.answered?.days ?? []).filter((d) => !c.answered!.working.includes(d)),
          usual: MON_FRI,
          perWeek: POLICY.workDaysPerWeek,
          startDate: c.startDate ?? "2025-01-06",
          endDate: c.endDate ?? null,
        })
      : [];
  const ruled = noShift.filter((d) => d.how !== "unclear");
  const lastThere = [...there, ...ruled.map((d) => d.date)].sort().at(-1) ?? null;
  const allLeave =
    c.leave !== undefined &&
    c.leave.from <= CYCLE.start &&
    c.leave.to >= CYCLE.end &&
    ruled.some((d) => d.working) &&
    ruled.length === noShift.length;
  return {
    workerId: randomUUID(),
    employmentType: "permanent",
    startDate: c.startDate ?? "2025-01-06",
    endDate: c.endDate ?? null,
    usualWorkDays: null,
    payRates: [c.payRate ?? rate("monthly", 200_000)],
    shifts: rota.map((date) => ({ date, onLeave: onLeave(c, date) })),
    // As the payroll read sends it: shifts at the company's own premises don't count here.
    lastRostered: null,
    lines: c.worked.map((workDate, i) => ({
      id: randomUUID(),
      workDate,
      workedMinutes: 480,
      otMinutes: i === 0 ? (c.overtimeMinutes ?? 0) : 0,
      hasShift: shifts.has(workDate),
      projectId: null,
    })),
    arrears: [],
    leave: c.leave
      ? [
          {
            requestId: randomUUID(),
            typeCode: c.leave.payPercent === 0 ? "unpaid" : "annual",
            counting: "working_days",
            startDate: c.leave.from,
            endDate: c.leave.to,
            payPercent: c.leave.payPercent,
            payBelowService: null,
          },
        ]
      : [],
    noShowDates: rota.filter((d) => !c.worked.includes(d) && !onLeave(c, d)),
    openLineCount: 0,
    ...(noShift.length > 0 ? { leaveNoShift: noShift.map((d) => ({ ...d, applies: true })) } : {}),
    ...officeFields(
      [{ from: CYCLE.start, to: CYCLE.end }],
      [],
      follows === "rota"
        ? [
            {
              siteId: SITE,
              ...based,
              // As the database reads it: their last shift there, up to the end of the cycle.
              lastRostered: c.next ? based.to : lastThere,
              ...(c.next && there.length === 0 && !allLeave ? { nothingPlanned: true } : {}),
            },
          ]
        : [],
    ),
  };
}

export function pay(c: Case, follows: "usual" | "rota"): EarningsResult & { gross: bigint } {
  const r = computeEarnings(
    {
      period: CYCLE,
      holidays: c.holidays ?? [],
      defaultWorkDays: MON_FRI,
      worker: employee(c, follows),
    },
    POLICY,
  );
  const deducted = sumKobo((r.deductions ?? []).map((d) => d.amountKobo));
  return { ...r, gross: sumKobo(r.lines.map((l) => l.amountKobo)) - deducted };
}

const without = (days: readonly string[], ...out: string[]) => days.filter((d) => !out.includes(d));
const add = (days: readonly string[], ...more: string[]) => [...days, ...more].sort();
const from = (days: readonly string[], d: string) => days.filter((x) => x >= d);
const upTo = (days: readonly string[], d: string) => days.filter((x) => x <= d);

export const tueSat = dates(TUE_SAT);
const wedSun = dates(WED_SUN);
export const monFri = dates(MON_FRI);
const monSat = dates([1, 2, 3, 4, 5, 6]);
// 4 days on, 4 days off.
const cycleOn = (anchor: string, a: string, b: string) => {
  const out: string[] = [];
  for (let d = anchor; d <= b; d = addDays(d, 8))
    for (let i = 0; i < 4; i += 1)
      if (addDays(d, i) >= a && addDays(d, i) <= b) out.push(addDays(d, i));
  return out;
};
const fourOn = [6, 7, 8, 9, 14, 15, 16, 17].map((n) => `2026-10-${String(n).padStart(2, "0")}`);
const fourOnAll = cycleOn("2026-09-20", CYCLE.start, CYCLE.end);
const nextFourOn = cycleOn("2026-09-20", NEXT.start, NEXT.end);
const nextTueSat = dates(TUE_SAT, NEXT.start, NEXT.end);
const nextWedSun = dates(WED_SUN, NEXT.start, NEXT.end);
const nextMonFri = dates(MON_FRI, NEXT.start, NEXT.end);
const leaveDays = ["2026-10-09", "2026-10-10"]; // Friday and Saturday
/** Out for the whole cycle, on the rota before and after it. */
const wholeCycle = {
  rota: tueSat,
  worked: [],
  before: dates(TUE_SAT, BEFORE.start, BEFORE.end),
  next: nextTueSat,
};
const fourLeave = { from: "2026-10-06", to: "2026-10-13", payPercent: 0 };

export const CASES = {
  normal: { rota: tueSat, worked: tueSat, next: nextTueSat },
  overtime: { rota: tueSat, worked: tueSat, overtimeMinutes: 120, next: nextTueSat },
  missed: { rota: tueSat, worked: without(tueSat, "2026-10-10"), next: nextTueSat },
  sixth: { rota: add(monFri, "2026-10-10"), worked: add(monFri, "2026-10-10"), next: nextMonFri },
  extra: { rota: tueSat, worked: add(tueSat, "2026-10-05"), next: nextTueSat },
  holiday: { rota: tueSat, worked: tueSat, holidays: [HOLIDAY], next: nextTueSat },
  holidayOff: {
    rota: tueSat,
    worked: without(tueSat, HOLIDAY),
    holidays: [HOLIDAY],
    next: nextTueSat,
  },
  paidLeave: {
    rota: tueSat,
    worked: without(tueSat, ...leaveDays),
    leave: { from: leaveDays[0]!, to: leaveDays[1]!, payPercent: 100 },
    next: nextTueSat,
  },
  unpaidLeave: {
    rota: tueSat,
    worked: without(tueSat, ...leaveDays),
    leave: { from: leaveDays[0]!, to: leaveDays[1]!, payPercent: 0 },
    next: nextTueSat,
  },
  joiner: {
    rota: from(wedSun, "2026-10-05"),
    worked: from(wedSun, "2026-10-05"),
    startDate: "2026-10-05",
    next: nextWedSun,
  },
  leaver: {
    rota: upTo(wedSun, "2026-10-04"),
    worked: upTo(wedSun, "2026-10-04"),
    endDate: "2026-10-04",
  },
  daily: { payRate: rate("daily", 8_000), rota: tueSat, worked: tueSat, next: nextTueSat },
  hourly: { payRate: rate("hourly", 1_000), rota: tueSat, worked: tueSat, next: nextTueSat },
  moved: {
    rota: [...upTo(monFri, "2026-10-04"), ...from(tueSat, "2026-10-05")],
    worked: [...upTo(monFri, "2026-10-04"), ...from(tueSat, "2026-10-05")],
    based: { from: "2026-10-05", to: CYCLE.end },
    next: nextTueSat,
  },
  stops: { rota: upTo(tueSat, "2026-10-03"), worked: tueSat },
  neverOn: { rota: [], worked: monFri },
  oneShift: {
    rota: ["2026-10-17"],
    worked: add(monFri, "2026-10-17"),
  },
  monSat: { rota: monSat, worked: monSat, next: dates([1, 2, 3, 4, 5, 6], NEXT.start, NEXT.end) },
  joinerFour: {
    rota: fourOn,
    worked: fourOn,
    startDate: "2026-10-05",
    next: nextFourOn,
  },
  startsNext: { rota: [], worked: monFri, next: nextMonFri },
  // Leave approved before anyone planned the rota: the rota holds no shift on those days.
  paidFirst: {
    rota: tueSat,
    worked: without(tueSat, ...leaveDays),
    leave: { from: leaveDays[0]!, to: leaveDays[1]!, payPercent: 100 },
    leaveFirst: true,
    next: nextTueSat,
  },
  halfFirst: {
    rota: tueSat,
    worked: without(tueSat, ...leaveDays),
    leave: { from: leaveDays[0]!, to: leaveDays[1]!, payPercent: 50 },
    leaveFirst: true,
    next: nextTueSat,
  },
  unpaidFirst: {
    rota: tueSat,
    worked: without(tueSat, ...leaveDays),
    leave: { from: leaveDays[0]!, to: leaveDays[1]!, payPercent: 0 },
    leaveFirst: true,
    next: nextTueSat,
  },
  allPaidFirst: {
    ...wholeCycle,
    leave: { from: CYCLE.start, to: CYCLE.end, payPercent: 100 },
    leaveFirst: true,
  },
  allUnpaidFirst: {
    ...wholeCycle,
    leave: { from: CYCLE.start, to: CYCLE.end, payPercent: 0 },
    leaveFirst: true,
  },
  joinerFirst: {
    rota: from(wedSun, "2026-10-05"),
    worked: from(wedSun, "2026-10-05").filter((d) => d < "2026-10-14"),
    startDate: "2026-10-05",
    leave: { from: "2026-10-14", to: "2026-10-18", payPercent: 100 },
    leaveFirst: true,
    next: nextWedSun,
  },
  leaverFirst: {
    rota: upTo(wedSun, "2026-10-04"),
    worked: without(upTo(wedSun, "2026-10-04"), "2026-09-25", "2026-09-26", "2026-09-27"),
    before: dates(WED_SUN, BEFORE.start, BEFORE.end),
    endDate: "2026-10-04",
    leave: { from: "2026-09-25", to: "2026-09-27", payPercent: 100 },
    leaveFirst: true,
  },
  fourPlanned: {
    rota: fourOnAll,
    worked: fourOnAll.filter((d) => d < fourLeave.from || d > fourLeave.to),
    leave: fourLeave,
    next: nextFourOn,
  },
  fourUnclear: {
    rota: fourOnAll,
    worked: fourOnAll.filter((d) => d < fourLeave.from || d > fourLeave.to),
    leave: fourLeave,
    leaveFirst: true,
    next: nextFourOn,
  },
  fourAnswered: {
    rota: fourOnAll,
    worked: fourOnAll.filter((d) => d < fourLeave.from || d > fourLeave.to),
    leave: fourLeave,
    leaveFirst: true,
    answered: {
      days: [6, 7, 8, 9, 10, 11, 12, 13].map((n) => `2026-10-${String(n).padStart(2, "0")}`),
      working: ["2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09"],
    },
    next: nextFourOn,
  },
} satisfies Record<string, Case>;
