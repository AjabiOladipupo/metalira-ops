/**
 * Slice L2.19 (owner decision 13, 3 Dec 2026; confirm with an adviser): a rotation worker's
 * unapproved days off are deducted at monthly gross x days ÷ rostered working days in the cycle.
 *
 * The October 2026 cycle runs Sunday 20 Sep to Monday 19 Oct 2026 (30 days). The worker is on
 * "5 on, 2 off" (DDDDDOO) from Sunday 20 Sep, so Sunday to Thursday are working days and Friday
 * and Saturday are off: 22 rostered days. Pay is ₦120,000 a month (₦60,000 basic, ₦36,000 housing,
 * ₦24,000 transport).
 */
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { addDays } from "@/lib/dates";
import { allocateKobo, roundHalfUp, sumKobo } from "@/lib/money";
import type { EarningLine } from "@/lib/payroll/earning-lines";
import {
  computeEarnings,
  POLICY_DEFAULTS,
  type EarningsInput,
  type EarningsWorker,
  type PayPolicy,
  type RotationDaysInput,
} from "@/lib/payroll/earnings";
import { parseRotationDays, type PayRateInput } from "@/lib/payroll/inputs";
import { workerAnomalies } from "@/lib/payroll/run";
import { describeAnomaly } from "@/lib/payroll/anomaly-text";
import { NTA_2025_V2 } from "@/lib/payroll/rule-set";
import { codeOn } from "@/lib/roster/rotation";

const OCT = { start: "2026-09-20", end: "2026-10-19" };
const MON_FRI = [1, 2, 3, 4, 5];
const POLICY: PayPolicy = {
  standardShiftMinutes: 480,
  hourlyRateDivisorDays: 20,
  workDaysPerWeek: 5,
  ...POLICY_DEFAULTS,
};
const GROSS = 12_000_000n;
const CYCLE = "DDDDDOO";

function monthly(over: Partial<PayRateInput> = {}): PayRateInput {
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
    ...over,
  };
}

/** Every working day of the rotation in the cycle. */
const WORKING = Array.from({ length: 30 }, (_, i) => addDays(OCT.start, i)).filter(
  (d) => codeOn(CYCLE, OCT.start, d) === "D",
);

function rotation(over: Partial<RotationDaysInput> = {}): RotationDaysInput {
  return { ranges: [{ from: OCT.start, to: OCT.end }], absentDates: [], openDates: [], ...over };
}

function worker(over: Partial<EarningsWorker> = {}): EarningsWorker {
  return {
    workerId: randomUUID(),
    employmentType: "permanent",
    startDate: "2025-01-06",
    endDate: null,
    usualWorkDays: null,
    payRates: [monthly()],
    shifts: WORKING.map((date) => ({ date, onLeave: false })),
    lastRostered: OCT.end,
    lines: [],
    arrears: [],
    leave: [],
    noShowDates: [],
    openLineCount: 0,
    rotation: rotation(),
    ...over,
  };
}

function run(w: EarningsWorker, over: Partial<EarningsInput> = {}) {
  return computeEarnings(
    { period: OCT, holidays: [], defaultWorkDays: MON_FRI, worker: w, ...over },
    POLICY,
  );
}

const total = (lines: readonly EarningLine[]) => sumKobo(lines.map((l) => l.amountKobo));
const rotationLines = (lines: readonly EarningLine[]) =>
  lines.filter((l) => l.label.startsWith("Unapproved days off on the rotation"));

describe("the rotation fixture", () => {
  it("has 22 rostered working days, Sunday to Thursday", () => {
    expect(WORKING).toHaveLength(22);
    expect(WORKING).not.toContain("2026-09-25"); // Friday
    expect(WORKING).not.toContain("2026-09-26"); // Saturday
    const r = run(worker());
    expect(r.days.rostered).toBe(22);
    expect(total(r.lines)).toBe(GROSS);
    expect(rotationLines(r.lines)).toEqual([]);
    expect(r.flags).not.toContain("rotation_days_deducted");
  });
});

describe("unapproved days off on a rotation (owner decision 13)", () => {
  it("deducts monthly gross x 2 ÷ 22, rounded half up once, split with allocateKobo", () => {
    const absent = ["2026-09-28", "2026-10-07"];
    const r = run(worker({ rotation: rotation({ absentDates: absent }) }));
    const exact = roundHalfUp(GROSS * 2n, 22n);
    expect(exact).toBe(1_090_909n);
    const lines = rotationLines(r.lines);
    expect(total(lines)).toBe(-exact);
    expect(lines.map((l) => -l.amountKobo)).toEqual(
      allocateKobo(exact, [6_000_000n, 3_600_000n, 2_400_000n]),
    );
    expect(lines.every((l) => l.code === "leave_deduction" && l.sources.length === 0)).toBe(true);
    expect(lines[0]).toMatchObject({ pensionable: true, nhfBase: true, taxable: true });
    expect(lines[0]!.label).toBe(
      "Unapproved days off on the rotation, 28 Sep, 7 Oct (2 days), basic",
    );
    expect(total(r.lines)).toBe(GROSS - exact);
    expect(r.flags).toContain("rotation_days_deducted");
    expect(r.days.rotationDeductedDates).toEqual(absent);
    const step = r.trace.find((t) => t.step === "rotation_absence")!;
    expect(step.ruleRef).toContain("confirm with an adviser");
    expect(step.inputs).toMatchObject({ days: 2, rostered_days: 22 });
  });

  it("joins consecutive days in the label", () => {
    const absent = ["2026-10-04", "2026-10-05", "2026-10-06"];
    const r = run(worker({ rotation: rotation({ absentDates: absent }) }));
    expect(rotationLines(r.lines)[0]!.label).toBe(
      "Unapproved days off on the rotation, 4 to 6 Oct (3 days), basic",
    );
    expect(total(rotationLines(r.lines))).toBe(-roundHalfUp(GROSS * 3n, 22n));
  });

  it("never deducts an off day of the rotation, a day outside it, or a day with no shift", () => {
    const r = run(
      worker({
        rotation: rotation({
          ranges: [{ from: "2026-10-01", to: OCT.end }],
          // Friday 25 Sep is an off day; 28 Sep is before the rotation starts.
          absentDates: ["2026-09-25", "2026-09-28"],
        }),
      }),
    );
    expect(rotationLines(r.lines)).toEqual([]);
    expect(r.flags).not.toContain("rotation_days_deducted");
  });

  it("lists days not decided yet without deducting them", () => {
    const r = run(
      worker({ rotation: rotation({ absentDates: ["2026-10-07"], openDates: ["2026-10-08"] }) }),
    );
    expect(total(rotationLines(r.lines))).toBe(-roundHalfUp(GROSS, 22n));
    expect(r.days.rotationDeductedDates).toEqual(["2026-10-07"]);
    expect(r.days.rotationOpenDates).toEqual(["2026-10-08"]);
  });

  it("never deducts a day of approved leave (leave decides its own pay)", () => {
    const leave = {
      requestId: randomUUID(),
      typeCode: "annual",
      counting: "working_days" as const,
      startDate: "2026-10-05",
      endDate: "2026-10-06",
      payPercent: 100,
      payBelowService: false,
    };
    const r = run(
      worker({
        leave: [leave],
        rotation: rotation({ absentDates: ["2026-10-05", "2026-10-06", "2026-10-07"] }),
      }),
    );
    expect(r.days.rotationDeductedDates).toEqual(["2026-10-07"]);
    expect(total(rotationLines(r.lines))).toBe(-roundHalfUp(GROSS, 22n));
  });

  it("never deducts a public holiday", () => {
    const r = run(worker({ rotation: rotation({ absentDates: ["2026-10-01", "2026-10-07"] }) }), {
      holidays: ["2026-10-01"],
    });
    expect(r.days.rotationDeductedDates).toEqual(["2026-10-07"]);
  });

  it("never deducts an office day (office pay follows the usual days, HO.2)", () => {
    const r = run(
      worker({
        officeDays: [{ from: "2026-10-05", to: OCT.end }],
        rotation: rotation({ absentDates: ["2026-09-28", "2026-10-07"] }),
      }),
    );
    expect(r.days.rotationDeductedDates).toEqual(["2026-09-28"]);
  });

  it("for a joiner mid-cycle, counts only employed days, over the cycle's rostered days", () => {
    const r = run(
      worker({
        startDate: "2026-10-01",
        rotation: rotation({ absentDates: ["2026-09-28", "2026-10-07"] }),
      }),
    );
    expect(r.days.rotationDeductedDates).toEqual(["2026-10-07"]);
    // The base stays the cycle's 22 rostered days, as unpaid leave's does.
    expect(total(rotationLines(r.lines))).toBe(-roundHalfUp(GROSS, 22n));
  });

  it("for a leaver mid-cycle, never counts a day after the last day", () => {
    const r = run(
      worker({
        endDate: "2026-10-05",
        rotation: rotation({ absentDates: ["2026-10-04", "2026-10-07"] }),
      }),
    );
    expect(r.days.rotationDeductedDates).toEqual(["2026-10-04"]);
  });

  it("deducts nothing when the cycle has no rostered days", () => {
    const r = run(
      worker({
        shifts: [],
        lastRostered: null,
        usualWorkDays: [],
        rotation: rotation({ absentDates: ["2026-10-07"] }),
      }),
      { defaultWorkDays: [] },
    );
    expect(r.days.rostered).toBe(0);
    expect(rotationLines(r.lines)).toEqual([]);
  });

  it("never deducts for daily or hourly pay", () => {
    const daily = monthly({
      payType: "daily",
      basic: 0n,
      housing: 0n,
      transport: 0n,
      dailyRate: 800_000n,
    });
    const r = run(
      worker({ payRates: [daily], rotation: rotation({ absentDates: ["2026-10-07"] }) }),
    );
    expect(rotationLines(r.lines)).toEqual([]);
  });

  it("never takes more than the cycle's salary", () => {
    const r = run(worker({ rotation: rotation({ absentDates: WORKING }) }));
    expect(total(rotationLines(r.lines))).toBe(-GROSS);
    expect(total(r.lines)).toBe(0n);
  });

  it("splits across two pay versions, each day at its own rate", () => {
    const v1 = monthly({ effectiveTo: "2026-10-04" });
    const v2 = monthly({
      effectiveFrom: "2026-10-05",
      basic: 7_500_000n,
      housing: 4_500_000n,
      transport: 3_000_000n,
    });
    const r = run(
      worker({
        payRates: [v1, v2],
        rotation: rotation({ absentDates: ["2026-09-28", "2026-10-07"] }),
      }),
    );
    expect(total(rotationLines(r.lines))).toBe(-roundHalfUp(GROSS + 15_000_000n, 22n));
  });

  it("changes nothing for a worker with no rotation", () => {
    const r = run(worker({ rotation: undefined }));
    expect(total(r.lines)).toBe(GROSS);
    expect(r.days.rotationDeductedDates).toBeUndefined();
  });
});

describe("HR sees each deduction in the run, with its days", () => {
  it("raises a warning with the days and dates, and plain text", () => {
    const absent = ["2026-09-28", "2026-10-07"];
    const r = run(
      worker({ rotation: rotation({ absentDates: absent, openDates: ["2026-10-08"] }) }),
    );
    const anomalies = workerAnomalies({
      workerId: "w1",
      employmentType: "permanent",
      startDate: "2025-01-06",
      endDate: null,
      period: OCT,
      taxState: "Lagos",
      pfaName: "A PFA",
      hasRsaPin: true,
      earningsFlags: r.flags,
      noShowDates: r.days.noShowDates,
      rotationDeductedDates: r.days.rotationDeductedDates ?? [],
      rotationOpenDates: r.days.rotationOpenDates ?? [],
      payslip: null,
      bank: null,
      previousNetKobo: null,
      paidBefore: true,
      rules: NTA_2025_V2,
    });
    const found = anomalies.find((a) => a.code === "rotation_days_deducted")!;
    expect(found).toMatchObject({
      severity: "warning",
      detail: { days: 2, dates: absent, open_days: 1 },
    });
    const text = describeAnomaly(found.code, found.detail, "Bisi Ade");
    expect(text.title).toBe("2 unapproved days off deducted · Bisi Ade");
    expect(text.body).toContain("confirm with an adviser");
    expect(text.body).toContain("1 more day still open");
  });
});

describe("payroll_rotation_days", () => {
  it("parses the function's answer by worker", () => {
    const map = parseRotationDays({
      version: 1,
      period: OCT,
      workers: [
        {
          worker_id: "00000000-0000-4000-8000-000000000001",
          ranges: [{ from: OCT.start, to: OCT.end }],
          absent_dates: ["2026-10-07"],
          open_dates: [],
        },
      ],
    });
    expect(map.get("00000000-0000-4000-8000-000000000001")).toEqual({
      ranges: [{ from: OCT.start, to: OCT.end }],
      absentDates: ["2026-10-07"],
      openDates: [],
    });
  });

  it("refuses a shape it doesn't know", () => {
    expect(() => parseRotationDays({ version: 2, workers: [] })).toThrow();
  });
});
