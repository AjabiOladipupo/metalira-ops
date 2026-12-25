/**
 * Slice 3.5: a company's overtime rules in the earnings stage, to the kobo. ₦120,000 a month is
 * ₦750 an hour. With no rule the earnings are exactly what they were.
 */
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  computeEarnings,
  POLICY_DEFAULTS,
  type DayPolicy,
  type EarningsWorker,
  type PayPolicy,
} from "@/lib/payroll/earnings";
import type { PayRateInput } from "@/lib/payroll/inputs";
import { overtimePolicyOf, WORK_RULES_OFF, workRulesOn } from "@/lib/work-rules";

const OCT = { start: "2026-09-20", end: "2026-10-19" };
const POLICY: PayPolicy = {
  standardShiftMinutes: 480,
  hourlyRateDivisorDays: 20,
  workDaysPerWeek: 5,
  ...POLICY_DEFAULTS,
};
const MONDAY = "2026-09-21";
const SATURDAY = "2026-09-26";

const rate = (over: Partial<PayRateInput> = {}): PayRateInput => ({
  id: randomUUID(),
  payType: "monthly",
  basic: 6_000_000n,
  housing: 3_600_000n,
  transport: 2_400_000n,
  otherAllowances: 0n,
  dailyRate: 0n,
  hourlyRate: 0n,
  effectiveFrom: "2025-01-01",
  effectiveTo: null,
  ...over,
});

const line = (workDate: string, workedMinutes: number, otMinutes = 0, hasShift = true) => ({
  id: randomUUID(),
  workDate,
  workedMinutes,
  otMinutes,
  hasShift,
  projectId: null,
});

function earn(
  payRate: PayRateInput,
  lines: EarningsWorker["lines"],
  on?: (date: string) => DayPolicy,
  holidays: string[] = [],
) {
  const worker: EarningsWorker = {
    workerId: randomUUID(),
    employmentType: "permanent",
    startDate: "2025-01-06",
    endDate: null,
    usualWorkDays: null,
    payRates: [payRate],
    shifts: [],
    lastRostered: null,
    lines,
    arrears: [],
    leave: [],
    noShowDates: [],
    openLineCount: 0,
  };
  return computeEarnings(
    {
      period: OCT,
      holidays,
      defaultWorkDays: [1, 2, 3, 4, 5],
      worker,
      ...(on ? { policyOn: on } : {}),
    },
    POLICY,
  );
}

const paid = (r: ReturnType<typeof earn>, code: string) =>
  r.lines.filter((l) => l.code === code).reduce((n, l) => n + l.amountKobo, 0n);

const AFTER_EIGHT: DayPolicy = { otAfterMinutes: 480, weekdayOvertimeBps: 15_000 };

describe("overtime rules", () => {
  it("leaves a company with none exactly as it was", () => {
    const lines = [line(MONDAY, 720), line(SATURDAY, 240, 0, false)];
    const month = rate();
    const plain = earn(month, lines);
    const off = earn(month, lines, () => overtimePolicyOf(WORK_RULES_OFF));
    expect(off.lines).toEqual(plain.lines);
    expect(off.trace).toEqual(plain.trace);
    expect(paid(plain, "overtime")).toBe(0n);
  });

  it("pays hours past the threshold at the company's rate", () => {
    const r = earn(rate(), [line(MONDAY, 720)], () => AFTER_EIGHT);
    // 4 h x ₦750 x 1.5.
    expect(paid(r, "overtime")).toBe(450_000n);
  });

  it("splits a daily worker's long day, and an hourly worker's", () => {
    const daily = earn(
      rate({ payType: "daily", dailyRate: 400_000n }),
      [line(MONDAY, 600)],
      () => ({
        otAfterMinutes: 480,
        weekdayOvertimeBps: 12_500,
      }),
    );
    expect(paid(daily, "daily_pay")).toBe(400_000n);
    // 2 h of ₦4,000 ÷ 8 h x 1.25.
    expect(paid(daily, "overtime")).toBe(125_000n);

    const hourly = earn(
      rate({ payType: "hourly", hourlyRate: 100_000n }),
      [line(MONDAY, 600)],
      () => AFTER_EIGHT,
    );
    expect(paid(hourly, "hourly_pay")).toBe(800_000n);
    expect(paid(hourly, "overtime")).toBe(300_000n);
  });

  it("uses the rest-day rate on a day that isn't a working day", () => {
    const r = earn(rate(), [line(SATURDAY, 300, 0, false)], () => ({
      weekdayOvertimeBps: 15_000,
      restDayOvertimeBps: 20_000,
    }));
    // The flat 8 h off-day pay x ₦750 x 2.0.
    expect(paid(r, "off_day")).toBe(1_200_000n);
  });

  it("uses the company's holiday rate in place of overtime x holiday pay", () => {
    const r = earn(rate(), [line("2026-10-01", 480)], () => ({ holidayAbsoluteBps: 20_000 }), [
      "2026-10-01",
    ]);
    expect(paid(r, "public_holiday")).toBe(1_200_000n);
  });

  it("applies each version only from its own day", () => {
    const versions = [
      { ...WORK_RULES_OFF, id: "v", effectiveFrom: "2026-09-28", otAfterMinutes: 480 },
    ];
    const r = earn(rate(), [line(MONDAY, 720), line("2026-09-28", 720)], (date) =>
      overtimePolicyOf(workRulesOn(versions, date)),
    );
    // Only the second day: 4 h x ₦750 at 1.0x.
    expect(paid(r, "overtime")).toBe(300_000n);
  });
});

describe("public holidays are never split by the hours threshold", () => {
  const holiday = "2026-10-01";
  it.each([600, 240])("threshold %i minutes, 480 minute shift with 60 over", (after) => {
    for (const payRate of [
      rate({ payType: "hourly", hourlyRate: 100_000n }),
      rate({ payType: "daily", dailyRate: 400_000n }),
      rate(),
    ]) {
      const lines = [line(holiday, 480, 60)];
      const plain = earn(payRate, lines, undefined, [holiday]);
      const ruled = earn(payRate, lines, () => ({ otAfterMinutes: after }), [holiday]);
      expect(ruled.lines.map((l) => [l.code, l.amountKobo])).toEqual(
        plain.lines.map((l) => [l.code, l.amountKobo]),
      );
    }
  });

  it("holds for a late holiday day paid as arrears", () => {
    const day = {
      ...line("2026-09-10", 480, 60),
      periodStart: "2026-08-20",
      weekShiftDays: 1,
      weekShiftRank: 1,
      weekOffDaysPaid: 0,
    };
    const run = (on?: (d: string) => DayPolicy) =>
      computeEarnings(
        {
          period: OCT,
          holidays: ["2026-09-10"],
          defaultWorkDays: [1, 2, 3, 4, 5],
          worker: {
            workerId: randomUUID(),
            employmentType: "permanent",
            startDate: "2025-01-06",
            endDate: null,
            usualWorkDays: null,
            payRates: [rate({ payType: "hourly", hourlyRate: 100_000n })],
            shifts: [],
            lastRostered: null,
            lines: [],
            arrears: [day],
            leave: [],
            noShowDates: [],
            openLineCount: 0,
          },
          ...(on ? { policyOn: on } : {}),
        },
        POLICY,
      );
    expect(
      paid(
        run(() => ({ otAfterMinutes: 600 })),
        "arrears",
      ),
    ).toBe(paid(run(), "arrears"));
  });
});
