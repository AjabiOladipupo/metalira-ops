/**
 * The people and rotas behind docs/examples/rota-pay-examples.md (slice 12.7), worked out by the
 * payroll engine twice: today's rule (the usual days) and with the place on the rota.
 */
import { randomUUID } from "node:crypto";

import { addDays } from "@/lib/dates";
import { isoWeekday } from "@/lib/headcount";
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
/** Next cycle's rota is already planned. */
export const NEXT = "2026-10-20";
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
  /** Their first shift after the cycle. None: the next cycle's rota isn't planned yet. */
  nextShift?: string;
}

export function employee(c: Case, follows: "usual" | "rota"): EarningsWorker {
  const shifts = new Set(c.rota);
  const based = c.based ?? { from: CYCLE.start, to: CYCLE.end };
  const there = c.rota.filter((d) => d >= based.from && d <= based.to);
  const onLeave = (d: string) => c.leave !== undefined && d >= c.leave.from && d <= c.leave.to;
  return {
    workerId: randomUUID(),
    employmentType: "permanent",
    startDate: c.startDate ?? "2025-01-06",
    endDate: c.endDate ?? null,
    usualWorkDays: null,
    payRates: [c.payRate ?? rate("monthly", 200_000)],
    shifts: c.rota.map((date) => ({ date, onLeave: onLeave(date) })),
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
    noShowDates: c.rota.filter((d) => !c.worked.includes(d) && !onLeave(d)),
    openLineCount: 0,
    ...officeFields(
      [{ from: CYCLE.start, to: CYCLE.end }],
      [],
      follows === "rota"
        ? [
            {
              siteId: SITE,
              ...based,
              // As the database reads it: their last shift there, up to the end of the cycle.
              lastRostered: c.nextShift ? based.to : (there.at(-1) ?? null),
              ...(c.nextShift && there.length === 0 ? { nothingPlanned: true } : {}),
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
