/**
 * Slice L2.19 (owner decision 13, 3 Dec 2026; confirm with an adviser): a rotation worker's
 * unapproved days off are deducted at monthly gross x days ÷ working days on the rota in the cycle.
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
import { parseRotationDays, type LeaveInput, type PayRateInput } from "@/lib/payroll/inputs";
import { correctionEarnings } from "@/lib/payroll/off-cycle";
import { resultsPayload, workerAnomalies, workerPayslip } from "@/lib/payroll/run";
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
const ROT_ID = "00000000-0000-4000-8000-0000000000aa";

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
  return {
    ranges: [{ rotationId: ROT_ID, from: OCT.start, to: OCT.end }],
    absentDates: [],
    openDates: [],
    // The contract clause is confirmed in these cases; "without the contract clause" covers false.
    clauseConfirmed: true,
    ...over,
  };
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
  lines.filter((l) => l.label.startsWith("Wage adjustment: unworked days"));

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
    // Each line names both days as rotation_day sources of the rotation version (review H1).
    for (const l of lines) {
      expect(l.code).toBe("leave_deduction");
      expect(l.sources).toEqual([
        { kind: "rotation_day", id: ROT_ID, date: "2026-09-28" },
        { kind: "rotation_day", id: ROT_ID, date: "2026-10-07" },
      ]);
    }
    expect(lines[0]).toMatchObject({ pensionable: true, nhfBase: true, taxable: true });
    expect(lines[0]!.label).toBe("Wage adjustment: unworked days, 28 Sep, 7 Oct (2 days), basic");
    expect(total(r.lines)).toBe(GROSS - exact);
    expect(r.flags).toContain("rotation_days_deducted");
    expect(r.days.rotationDeductedDates).toEqual(absent);
    const step = r.trace.find((t) => t.step === "rotation_absence")!;
    expect(step.ruleRef).toContain(
      "a wage adjustment for unworked days, outside the one-third cap",
    );
    expect(step.inputs).toMatchObject({ days: 2, rostered_days: 22 });
  });

  it("joins consecutive days in the label", () => {
    const absent = ["2026-10-04", "2026-10-05", "2026-10-06"];
    const r = run(worker({ rotation: rotation({ absentDates: absent }) }));
    expect(rotationLines(r.lines)[0]!.label).toBe(
      "Wage adjustment: unworked days, 4 to 6 Oct (3 days), basic",
    );
    expect(total(rotationLines(r.lines))).toBe(-roundHalfUp(GROSS * 3n, 22n));
  });

  it("deducts only rostered days missed: a shift on an O day counts, no shift or outside the rotation doesn't", () => {
    // The rule is the roster, not the pattern: a day counts when a shift was rostered and missed.
    // Fri 25 Sep is an O day of the pattern with no shift: never deducted. Fri 9 Oct is an O day
    // the roster gave a shift (the rotation's off days move), missed: deducted. Mon 28 Sep is
    // before this version starts: never deducted. Tue 13 Oct has no shift at all: never deducted.
    const friday = "2026-10-09";
    expect(codeOn(CYCLE, OCT.start, friday)).toBe("O");
    const r = run(
      worker({
        shifts: [...WORKING.filter((d) => d !== "2026-10-13"), friday].map((date) => ({
          date,
          onLeave: false,
        })),
        rotation: rotation({
          ranges: [{ rotationId: ROT_ID, from: "2026-10-01", to: OCT.end }],
          absentDates: ["2026-09-25", "2026-09-28", friday, "2026-10-13"],
        }),
      }),
    );
    expect(r.days.rotationDeductedDates).toEqual([friday]);
    expect(total(rotationLines(r.lines))).toBe(-roundHalfUp(GROSS, BigInt(r.days.rostered)));
    expect(rotationLines(r.lines)[0]!.sources).toEqual([
      { kind: "rotation_day", id: ROT_ID, date: friday },
    ]);
  });

  it("names each day's own version when the rotation changed in the cycle", () => {
    const later = "00000000-0000-4000-8000-0000000000bb";
    const r = run(
      worker({
        rotation: rotation({
          ranges: [
            { rotationId: ROT_ID, from: OCT.start, to: "2026-10-04" },
            { rotationId: later, from: "2026-10-05", to: OCT.end },
          ],
          absentDates: ["2026-09-28", "2026-10-07"],
        }),
      }),
    );
    expect(rotationLines(r.lines)[0]!.sources).toEqual([
      { kind: "rotation_day", id: ROT_ID, date: "2026-09-28" },
      { kind: "rotation_day", id: later, date: "2026-10-07" },
    ]);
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
          ranges: [{ rotation_id: ROT_ID, from: OCT.start, to: OCT.end }],
          absent_dates: ["2026-10-07"],
          open_dates: [],
          deducted_dates: [],
          leave_refused_dates: [],
        },
        {
          // Listed only for a day a posted run deducted (review L-a, L-b): no ranges.
          worker_id: "00000000-0000-4000-8000-000000000002",
          ranges: [],
          absent_dates: [],
          open_dates: [],
          deducted_dates: ["2026-09-08"],
          leave_refused_dates: ["2026-09-08"],
        },
      ],
      clause_confirmed: false,
    });
    expect(map.get("00000000-0000-4000-8000-000000000001")).toEqual({
      ranges: [{ rotationId: ROT_ID, from: OCT.start, to: OCT.end }],
      absentDates: ["2026-10-07"],
      openDates: [],
      clauseConfirmed: false,
      deductedDates: [],
      leaveRefusedDates: [],
    });
    expect(map.get("00000000-0000-4000-8000-000000000002")).toMatchObject({
      ranges: [],
      deductedDates: ["2026-09-08"],
      leaveRefusedDates: ["2026-09-08"],
    });
  });

  it("refuses a shape it doesn't know", () => {
    expect(() => parseRotationDays({ version: 2, workers: [] })).toThrow();
    // Without the clause flag the run can't tell whether to deduct.
    expect(() => parseRotationDays({ version: 1, period: OCT, workers: [] })).toThrow();
    // A range without its rotation version can't name the deduction's source.
    expect(() =>
      parseRotationDays({
        version: 1,
        period: OCT,
        workers: [
          {
            worker_id: "w1",
            ranges: [{ from: OCT.start, to: OCT.end }],
            absent_dates: [],
            open_dates: [],
            deducted_dates: [],
            leave_refused_dates: [],
          },
        ],
        clause_confirmed: true,
      }),
    ).toThrow();
  });
});

const UNPAID = (startDate: string, endDate: string): LeaveInput => ({
  requestId: randomUUID(),
  typeCode: "unpaid",
  counting: "working_days",
  startDate,
  endDate,
  payPercent: 0,
  payBelowService: false,
});

describe("with the rest of the payslip (review M2)", () => {
  it("unpaid leave and the rotation together never take more than the salary", () => {
    // Basic ₦60,000.21 makes both deductions round up: 5 days of unpaid leave take ₦27,272.78 and
    // the 17 rotation days ₦92,727.44, a kobo more than the salary left, so the rotation is capped.
    const odd = monthly({ basic: 6_000_021n });
    const gross = 12_000_021n;
    const leave = UNPAID("2026-09-20", "2026-09-24");
    const r = run(
      worker({ payRates: [odd], leave: [leave], rotation: rotation({ absentDates: WORKING }) }),
    );
    const leaveLines = r.lines.filter((l) => l.label.startsWith("Unpaid leave"));
    expect(total(leaveLines)).toBe(-roundHalfUp(gross * 5n, 22n));
    // Leave days are never rotation days.
    expect(r.days.rotationDeductedDates).toEqual(WORKING.slice(5));
    const step = r.trace.find((t) => t.step === "rotation_absence")!;
    expect(step.inputs).toMatchObject({
      days: 17,
      deduction_kobo: roundHalfUp(gross * 17n, 22n).toString(),
      capped_kobo: (gross - roundHalfUp(gross * 5n, 22n)).toString(),
    });
    expect(step.formula).toContain("capped");
    expect(total(r.lines)).toBe(0n);
  });

  it("PAYE, pension and NHF follow the reduced pay, as for a lower salary", () => {
    const absent = ["2026-09-28", "2026-10-07"];
    const deducted = run(worker({ rotation: rotation({ absentDates: absent }) }));
    const parts = allocateKobo(roundHalfUp(GROSS * 2n, 22n), [6_000_000n, 3_600_000n, 2_400_000n]);
    // The same month on a salary already reduced by the deduction, with no rotation.
    const lower = run(
      worker({
        rotation: undefined,
        payRates: [
          monthly({
            basic: 6_000_000n - parts[0]!,
            housing: 3_600_000n - parts[1]!,
            transport: 2_400_000n - parts[2]!,
          }),
        ],
      }),
    );
    const slip = (earnings: ReturnType<typeof run>) =>
      workerPayslip(
        {
          employmentType: "permanent",
          earnings,
          adjustments: [],
          nhfOptIn: true,
          nhfNumberOnFile: true,
          annualRentKobo: 0n,
          carriedDeductionKobo: 0n,
        },
        NTA_2025_V2,
        { itfApplies: false, ruleSetId: "test" },
      );
    const a = slip(deducted);
    const b = slip(lower);
    expect(a.grossKobo).toBe(GROSS - roundHalfUp(GROSS * 2n, 22n));
    expect(a.grossKobo).toBe(b.grossKobo);
    expect(a.payeKobo).toBe(b.payeKobo);
    expect(a.pensionEmployeeKobo).toBe(b.pensionEmployeeKobo);
    expect(a.pensionEmployerKobo).toBe(b.pensionEmployerKobo);
    expect(a.nhfKobo).toBe(b.nhfKobo);
    expect(a.netKobo).toBe(b.netKobo);
    expect(a.payeKobo > 0n && a.pensionEmployeeKobo > 0n && a.nhfKobo > 0n).toBe(true);
    // Less than the full salary's, so the deduction came off before tax.
    const full = slip(run(worker({ rotation: undefined })));
    expect(a.payeKobo < full.payeKobo).toBe(true);
    expect(a.pensionEmployeeKobo < full.pensionEmployeeKobo).toBe(true);
    expect(a.nhfKobo < full.nhfKobo).toBe(true);

    // Saved as rotation_day sources, one day each (save_payroll_results checks the version).
    const payload = resultsPayload(
      OCT,
      [
        {
          workerId: "w1",
          employmentType: "permanent",
          taxState: "Lagos",
          pfaName: null,
          earnings: deducted,
          payslip: a,
        },
      ],
      [],
      false,
    );
    const stored = payload.payslips[0]!.lines.filter((l) =>
      l.label.startsWith("Wage adjustment: unworked days"),
    );
    expect(stored.length).toBe(3);
    for (const l of stored) {
      expect(l.sources).toEqual([
        { kind: "rotation_day", id: ROT_ID, from: "2026-09-28", to: "2026-09-28", off_day: false },
        { kind: "rotation_day", id: ROT_ID, from: "2026-10-07", to: "2026-10-07", off_day: false },
      ]);
    }
  });

  it("a correction run drops the rotation lines (they belong to the salary's run)", () => {
    const r = run(worker({ rotation: rotation({ absentDates: ["2026-10-07"] }) }));
    expect(rotationLines(r.lines).length).toBeGreaterThan(0);
    const c = correctionEarnings(r);
    expect(rotationLines(c.lines)).toEqual([]);
    expect(c.lines.some((l) => l.sources.some((s) => s.kind === "rotation_day"))).toBe(false);
    expect(c.days.rotationDeductedDates).toEqual([]);
  });
});

describe("deducted once (review H1)", () => {
  it("unpaid leave approved over a day before the run: the day is leave, never deducted twice", () => {
    const r = run(
      worker({
        leave: [UNPAID("2026-10-07", "2026-10-07")],
        rotation: rotation({ absentDates: ["2026-10-07"] }),
      }),
    );
    expect(r.days.rotationDeductedDates).toBeUndefined();
    expect(rotationLines(r.lines)).toEqual([]);
    // Unpaid leave alone takes the day, once.
    expect(total(r.lines)).toBe(GROSS - roundHalfUp(GROSS, 22n));
  });

  it("paid leave approved over a day before the run: the day is paid, nothing deducted", () => {
    const paid: LeaveInput = {
      ...UNPAID("2026-10-07", "2026-10-07"),
      typeCode: "annual",
      payPercent: 100,
    };
    const r = run(worker({ leave: [paid], rotation: rotation({ absentDates: ["2026-10-07"] }) }));
    expect(rotationLines(r.lines)).toEqual([]);
    expect(total(r.lines)).toBe(GROSS);
  });

  it("a day a posted run deducted is not in the next read, so the engine never deducts it again", () => {
    // payroll_rotation_days leaves out a day a standing rotation_day source holds; after posting
    // leave can't be approved over it (MLTA5, tests/rls/rotation-payroll.test.ts).
    const r = run(worker({ rotation: rotation({ absentDates: [] }) }));
    expect(rotationLines(r.lines)).toEqual([]);
    expect(total(r.lines)).toBe(GROSS);
  });
});

function anomaliesOf(r: ReturnType<typeof run>) {
  return workerAnomalies({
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
    rotationNotDeductedDates: r.days.rotationNotDeductedDates ?? [],
    rotationWorkedLaterDates: r.days.rotationWorkedLaterDates ?? [],
    rotationLeaveRefusedDates: r.days.rotationLeaveRefusedDates ?? [],
    payslip: null,
    bank: null,
    previousNetKobo: null,
    paidBefore: true,
    rules: NTA_2025_V2,
  });
}

describe("without the contract clause (employment lawyer, 4 Dec 2026)", () => {
  it("deducts nothing and warns for each day that would have been", () => {
    const absent = ["2026-09-28", "2026-10-07"];
    const r = run(
      worker({
        noShowDates: absent,
        rotation: rotation({ absentDates: absent, clauseConfirmed: false }),
      }),
    );
    expect(rotationLines(r.lines)).toEqual([]);
    expect(total(r.lines)).toBe(GROSS);
    expect(r.flags).toContain("rotation_days_not_deducted");
    expect(r.flags).not.toContain("rotation_days_deducted");
    expect(r.days.rotationNotDeductedDates).toEqual(absent);
    // The warning names the days; they aren't listed again as plain no-shows.
    expect(r.days.noShowDates).toEqual([]);
    const found = anomaliesOf(r).find((a) => a.code === "rotation_days_not_deducted")!;
    expect(found).toMatchObject({ severity: "warning", detail: { days: 2, dates: absent } });
    const text = describeAnomaly(found.code, found.detail, "Bisi Ade");
    expect(text.body).toContain(
      "Not deducted: confirm the contract clause in Settings > Payroll rules",
    );
  });

  it("deducts the same days once the clause is confirmed", () => {
    const absent = ["2026-09-28", "2026-10-07"];
    const r = run(worker({ rotation: rotation({ absentDates: absent, clauseConfirmed: true }) }));
    expect(total(rotationLines(r.lines))).toBe(-roundHalfUp(GROSS * 2n, 22n));
    expect(r.days.rotationNotDeductedDates).toBeUndefined();
  });
});

describe("after a deduction was posted (review L-a, L-b)", () => {
  const arrearsDay = (workDate: string, workedMinutes: number) => ({
    id: randomUUID(),
    workDate,
    workedMinutes,
    otMinutes: 0,
    hasShift: true,
    projectId: null,
    periodStart: "2026-08-20",
    weekShiftRank: 1,
    weekShiftDays: 5,
    weekOffDaysPaid: 0,
  });

  it("warns when an arrears day worked now was deducted as an unapproved day off", () => {
    const r = run(
      worker({
        arrears: [arrearsDay("2026-09-08", 480), arrearsDay("2026-09-09", 480)],
        rotation: rotation({ deductedDates: ["2026-09-08"] }),
      }),
    );
    expect(r.days.rotationWorkedLaterDates).toEqual(["2026-09-08"]);
    const found = anomaliesOf(r).find((a) => a.code === "rotation_day_worked_later")!;
    expect(found).toMatchObject({ severity: "warning", detail: { dates: ["2026-09-08"] } });
    expect(describeAnomaly(found.code, found.detail, "Bisi Ade").body).toContain(
      "Deducted as an unapproved day off but now worked: add a refund adjustment",
    );
  });

  it("never warns for an arrears day with no minutes", () => {
    const r = run(
      worker({
        arrears: [arrearsDay("2026-09-08", 0)],
        rotation: rotation({ deductedDates: ["2026-09-08"] }),
      }),
    );
    expect(r.days.rotationWorkedLaterDates).toBeUndefined();
  });

  it("warns for leave waiting over a deducted day, for a worker with no rotation this cycle", () => {
    const r = run(
      worker({
        rotation: rotation({
          ranges: [],
          deductedDates: ["2026-09-08"],
          leaveRefusedDates: ["2026-09-08"],
        }),
      }),
    );
    expect(total(r.lines)).toBe(GROSS);
    expect(r.days.rotationLeaveRefusedDates).toEqual(["2026-09-08"]);
    const found = anomaliesOf(r).find((a) => a.code === "rotation_leave_refused")!;
    expect(found).toMatchObject({ severity: "warning", detail: { dates: ["2026-09-08"] } });
    expect(describeAnomaly(found.code, found.detail, "Bisi Ade").body).toContain(
      "Leave refused over a deducted day: settle with an adjustment",
    );
  });
});
