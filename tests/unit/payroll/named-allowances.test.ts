/**
 * Slice 3.6: named allowances. October 2026 (20 Sep to 19 Oct), 21 rostered days. The worker is on
 * ₦120,000 a month (₦60,000 basic, ₦36,000 housing, ₦24,000 transport) plus ₦21,000 night
 * allowance, so the gross is ₦141,000. A company with none gets exactly what it got before.
 */
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { sumKobo } from "@/lib/money";
import { payHeadline } from "@/lib/people";
import { belowMinimumWage } from "@/lib/payroll/checks";
import {
  computeEarnings,
  POLICY_DEFAULTS,
  type EarningsWorker,
  type PayPolicy,
} from "@/lib/payroll/earnings";
import { grossToNet } from "@/lib/payroll/gross-to-net";
import type { PayRateInput } from "@/lib/payroll/inputs";
import { NTA_2025_V2 } from "@/lib/payroll/rule-set";
import { allowanceInput, addPayRateSchema, toPayRateRecord } from "@/server/people/schemas";

const OCT = { start: "2026-09-20", end: "2026-10-19" };
const POLICY: PayPolicy = {
  standardShiftMinutes: 480,
  hourlyRateDivisorDays: 20,
  workDaysPerWeek: 5,
  ...POLICY_DEFAULTS,
};
const NIGHT = randomUUID();

function rate(over: Partial<PayRateInput> = {}, pensionable = false): PayRateInput {
  return {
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
    items: [{ id: NIGHT, name: "Night allowance", amount: 2_100_000n, pensionable }],
    ...over,
  };
}

function plain(over: Partial<PayRateInput> = {}): PayRateInput {
  const { items: _items, ...r } = rate(over);
  return r;
}

function worker(over: Partial<EarningsWorker> = {}): EarningsWorker {
  return {
    workerId: randomUUID(),
    employmentType: "permanent",
    startDate: "2025-01-06",
    endDate: null,
    usualWorkDays: null,
    payRates: [rate()],
    shifts: [],
    lastRostered: null,
    lines: [],
    arrears: [],
    leave: [],
    noShowDates: [],
    openLineCount: 0,
    ...over,
  };
}

const earn = (w: EarningsWorker) =>
  computeEarnings(
    { period: OCT, holidays: [], defaultWorkDays: [1, 2, 3, 4, 5], worker: w },
    POLICY,
  );

const slip = (w: EarningsWorker) =>
  grossToNet(
    {
      employmentType: "permanent",
      earnings: earn(w).lines,
      nhfOptIn: true,
      nhfNumberOnFile: true,
      annualRentKobo: 0n,
      deductions: [],
      carriedDeductionKobo: 0n,
    },
    NTA_2025_V2,
    { itfApplies: true, ruleSetId: "r", priorTrace: [] },
  );

const named = (w: EarningsWorker) => earn(w).lines.filter((l) => l.code === "named_allowance");

describe("named allowances", () => {
  it("pays it by name, taxable, out of the pension and NHF bases by default", () => {
    expect(named(worker())).toMatchObject([
      {
        label: "Night allowance, 20 Sep to 19 Oct",
        amountKobo: 2_100_000n,
        pensionable: false,
        nhfBase: false,
        taxable: true,
      },
    ]);
    const s = slip(worker());
    expect(s.grossKobo).toBe(14_100_000n);
    // 8% of basic, housing and transport only; 2.5% of basic.
    expect(s.pensionEmployeeKobo).toBe(960_000n);
    expect(s.nhfKobo).toBe(150_000n);
    // NSITF 1% and ITF 1% of the whole gross.
    expect(s.nsitfKobo).toBe(141_000n);
    expect(s.itfKobo).toBe(141_000n);
  });

  it("counts in pensionable pay only when the company ticked it", () => {
    const s = slip(worker({ payRates: [rate({}, true)] }));
    expect(s.pensionEmployeeKobo).toBe(1_128_000n);
    expect(s.nhfKobo).toBe(150_000n);
  });

  it("prorates a joiner to the kobo with the other parts", () => {
    const r = earn(worker({ startDate: "2026-10-12" }));
    // 6 of 21 rostered days: ₦141,000 x 6 ÷ 21 = ₦40,285.71.
    expect(sumKobo(r.lines.map((l) => l.amountKobo))).toBe(4_028_571n);
    expect(r.lines.find((l) => l.code === "named_allowance")?.amountKobo).toBe(600_000n);
  });

  it("takes unpaid leave from it too, naming it", () => {
    const r = earn(
      worker({
        leave: [
          {
            requestId: randomUUID(),
            typeCode: "unpaid",
            counting: "working_days",
            startDate: "2026-10-05",
            endDate: "2026-10-09",
            payPercent: 0,
            payBelowService: false,
          },
        ],
      }),
    );
    const taken = r.lines.filter((l) => l.code === "leave_deduction");
    // ₦141,000 x 5 ÷ 21 = ₦33,571.43, split across the four parts.
    expect(sumKobo(taken.map((l) => l.amountKobo))).toBe(-3_357_143n);
    const night = taken.find((l) => l.label.endsWith(", night allowance"))!;
    expect(night.amountKobo).toBe(-500_000n);
    expect(night.pensionable).toBe(false);
  });

  it("prices an off day and the hourly rate on the whole monthly gross", () => {
    const off = {
      id: randomUUID(),
      workDate: "2026-10-03",
      workedMinutes: 480,
      otMinutes: 0,
      hasShift: false,
      projectId: null,
    };
    const without = earn(worker({ payRates: [plain()], lines: [off] })).lines;
    const withIt = earn(worker({ lines: [off] })).lines;
    const offDay = (lines: typeof without) => lines.find((l) => l.code === "off_day")!.amountKobo;
    expect(offDay(without)).toBe(600_000n);
    expect(offDay(withIt)).toBe(705_000n);
  });

  it("changes nothing for a company without any", () => {
    const w = worker({ payRates: [plain()] });
    const r = earn(w);
    expect(r.lines.map((l) => l.code)).toEqual(["basic", "housing", "transport"]);
    const salary = r.trace.find((t) => t.step === "salary")!;
    expect(salary.inputs).not.toHaveProperty("named_allowances_kobo");
  });

  it("counts for the minimum wage and the pay shown", () => {
    const low = rate({ basic: 4_000_000n, housing: 0n, transport: 0n });
    expect(payHeadline(low)).toBe(6_100_000n);
    expect(belowMinimumWage(low, 7_000_000n)).toBe(true);
    expect(belowMinimumWage(rate(), 7_000_000n)).toBe(false);
  });
});

describe("the pay form", () => {
  const id = randomUUID();

  it("reads the filled allowance fields and sends them with monthly pay", () => {
    const fields = { [`allowance.${id}`]: "5,000", "allowance.blank": " ", basic: "1" };
    expect(allowanceInput(fields)).toEqual({ [id]: "5,000" });
    const data = addPayRateSchema.parse({
      workerId: randomUUID(),
      payType: "monthly",
      basic: "100,000",
      effectiveFrom: "2026-11-01",
      allowances: allowanceInput(fields),
    });
    expect(toPayRateRecord("monthly", data, "2026-11-01", data.allowances).items).toEqual([
      { pay_item_id: id, amount_kobo: "500000" },
    ]);
    expect(toPayRateRecord("monthly", data, "2026-11-01", {})).not.toHaveProperty("items");
  });

  it("refuses them on daily pay", () => {
    const result = addPayRateSchema.safeParse({
      workerId: randomUUID(),
      payType: "daily",
      dailyRate: "5,000",
      effectiveFrom: "2026-11-01",
      allowances: { [id]: "100" },
    });
    expect(result.success).toBe(false);
  });
});
