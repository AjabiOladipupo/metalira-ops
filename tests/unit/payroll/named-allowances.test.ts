/**
 * Slice 3.6: named allowances. October 2026 (20 Sep to 19 Oct), 21 rostered days. The worker is on
 * ₦120,000 a month (₦60,000 basic, ₦36,000 housing, ₦24,000 transport) plus ₦21,000 night
 * allowance, so the gross is ₦141,000. A company with none gets exactly what it got before.
 */
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { sumKobo } from "@/lib/money";
import { refusalText } from "@/lib/refusals";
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
import { onboardingDbError } from "@/server/people/self-onboarding";
import { genericLineLabel, genericWording } from "@/server/lira/worker/reads";
import { allowanceInput, addPayRateSchema, toPayRateRecord } from "@/server/people/schemas";
import { allowanceRows } from "@/server/reports/accountant-pack-data";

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
  const r = rate(over);
  delete r.items;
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

describe("leave refunds and a change mid-cycle", () => {
  it("refunds an allowance's share of cancelled leave to the kobo, keeping its name", () => {
    const line = (component: string, amountKobo: bigint, pensionable: boolean) => ({
      code: "leave_deduction" as const,
      label: `Unpaid leave, 7 Sep to 11 Sep (5 days), ${component}`,
      wantedKobo: null,
      amountKobo,
      pensionable,
      taxable: true,
    });
    const r = earn(
      worker({
        leaveRefunds: [
          {
            requestId: randomUUID(),
            from: "2026-09-07",
            to: "2026-09-11",
            periodStart: "2026-08-20",
            periodEnd: "2026-09-19",
            lines: [line("basic", -1_428_571n, true), line("night allowance", -500_000n, false)],
          },
        ],
      }),
    );
    const back = r.lines.filter((l) => l.code === "leave_refund");
    expect(back.map((l) => l.amountKobo)).toEqual([1_428_571n, 500_000n]);
    expect(back[1]!.label).toMatch(/\), night allowance$/);
    expect(back[1]).toMatchObject({ pensionable: false, nhfBase: false, taxable: true });
  });

  it("splits a month between the rate without it and the rate with it", () => {
    const r = earn(
      worker({
        payRates: [plain({ effectiveTo: "2026-10-04" }), rate({ effectiveFrom: "2026-10-05" })],
      }),
    );
    // 10 of 21 rostered days before, 11 after: ₦120,000 x 10 ÷ 21 and ₦141,000 x 11 ÷ 21.
    expect(sumKobo(r.lines.map((l) => l.amountKobo))).toBe(5_714_286n + 7_385_714n);
    expect(r.lines.filter((l) => l.code === "named_allowance")).toMatchObject([
      { amountKobo: 1_100_000n },
    ]);
  });
});

describe("the accountant pack", () => {
  const runs = new Map([
    ["r1", { pay_date: "2026-10-25", period_start: "2026-09-20", period_end: "2026-10-19" }],
  ]);
  const slips = [
    { id: "s1", run_id: "r1", worker_id: "w", sign: 1 },
    { id: "s2", run_id: "r1", worker_id: "w", sign: -1 },
  ];
  const line = (payslip_id: string, code: string, label: string, amount_kobo: string) => ({
    payslip_id,
    code,
    label,
    amount_kobo,
  });
  const earned = "Night allowance, 20 Sep to 19 Oct";
  const off = "Unpaid leave, 5 Oct to 9 Oct (5 days), night allowance";
  const back = "Leave refund in Sep, cancelled after posting (7 Sep), night allowance";

  it("adds the earning, takes off unpaid leave, adds its refund, and counts a reversal against", () => {
    const rows = allowanceRows(
      ["Night allowance"],
      slips,
      [
        line("s1", "named_allowance", earned, "2100000"),
        line("s1", "leave_deduction", off, "-500000"),
        line("s1", "leave_refund", back, "300000"),
        line("s1", "leave_refund", "Leave refund (7 Sep), basic", "999"),
        line("s2", "named_allowance", earned, "2100000"),
      ],
      runs,
      new Map(),
    );
    expect(rows.map((r) => r.amountKobo)).toEqual([1_900_000n, -2_100_000n]);
  });
});

describe("what a worker's Lira is told", () => {
  const off = "Unpaid leave, 5 Oct to 9 Oct (5 days), night allowance";
  const basic = "Unpaid leave, 5 Oct to 9 Oct (5 days), basic";
  const lines = [
    { code: "leave_deduction", label: off, amountKobo: -500_000n },
    { code: "leave_deduction", label: basic, amountKobo: -100n },
    { code: "leave_refund", label: "Leave refund (7 Sep), taken after tax", amountKobo: 1n },
  ];

  it("masks the allowance's name on leave lines and in the figures", () => {
    const g = genericWording(lines);
    expect(lines.map((l) => g.line(l))).toEqual([
      "Unpaid leave, 5 Oct to 9 Oct (5 days), allowance",
      basic,
      "Leave refund (7 Sep), taken after tax",
    ]);
    expect(g.figures({ label: off })).toEqual({
      label: "Unpaid leave, 5 Oct to 9 Oct (5 days), allowance",
    });
    expect(g.replaced()).toBe(true);
  });

  it("never reads an allowance as an advance or a loan", () => {
    expect(genericLineLabel({ code: "named_allowance", label: "Advance party, 1 Oct" })).toBe(
      "Allowance",
    );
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

describe("the database's allowance refusals", () => {
  it.each(["MLPI0", "MLPI3", "MLPI4"])("shows %s in its own words", (code) => {
    const error = onboardingDbError({ code, message: "raw", details: "", hint: "" } as never, "x");
    expect(error.message).toBe(refusalText(code));
  });
});
