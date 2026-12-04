/**
 * Slice LW.1: the employment lawyer's answers of 4 Dec 2026 in the payroll engine.
 *
 * - Answer 3: the one-third cap's base is the period's earned pay after same-year unpaid leave
 *   arrears; clawbacks stay out of the base and inside the cap; a leaver's final payslip has no
 *   cap, and net pay is never below ₦0.
 * - Answer 4: a carried overpayment is measured against the pay date of the run that would take
 *   it; what is outside the 3 months is written off, oldest first.
 * - Answer 5 and Lira work answer 1: a loan's or advance's remainder is set off on final pay only
 *   under a signed agreement; what is left is the instalments not on a standing run × the last
 *   instalment.
 * - Lira work answer 1: final pay is due on the worker's last day.
 */
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { allocateKobo, parseNairaToKobo, type Kobo } from "@/lib/money";
import { carriedLedgers } from "@/lib/payroll/carried";
import type { DeductionLine, EarningLine, PayslipResult } from "@/lib/payroll/contract";
import { isRotationAdjustmentLabel, ROTATION_WAGE_ADJUSTMENT_LABEL } from "@/lib/payroll/earnings";
import { finalPayDue } from "@/lib/payroll/final-pay";
import { grossToNet } from "@/lib/payroll/gross-to-net";
import {
  correctionCarried,
  outstandingCorrectionLots,
  windowWriteOff,
  type LotSlip,
} from "@/lib/payroll/overpayment-window";
import { NTA_2025_V2 } from "@/lib/payroll/rule-set";
import { adjustmentLines, type RunAdjustment } from "@/lib/payroll/run";
import {
  agreementFits,
  seriesLeft,
  seriesSetOffLabel,
  type SeriesRow,
} from "@/lib/payroll/set-off";
import { overpaymentTooOld } from "@/lib/payroll/ytd";

const naira = (n: number): Kobo => parseNairaToKobo(String(n));
const REGULAR = naira(300_000);

function salary(grossKobo: Kobo, extra: EarningLine[] = []): EarningLine[] {
  const [basic, housing, transport] = allocateKobo(grossKobo, [5n, 3n, 2n]);
  const line = (code: "basic" | "housing" | "transport", amount: Kobo): EarningLine => ({
    code,
    label: code,
    amountKobo: amount,
    pensionable: true,
    nhfBase: code === "basic",
    taxable: true,
    sources: [],
  });
  return [
    line("basic", basic!),
    line("housing", housing!),
    line("transport", transport!),
    ...extra,
  ];
}

function slip(
  earnings: EarningLine[],
  o: { deductions?: Kobo[]; finalPayslip?: boolean; setOffs?: Kobo[] } = {},
): PayslipResult {
  return grossToNet(
    {
      employmentType: "permanent",
      earnings,
      nhfOptIn: false,
      annualRentKobo: 0n,
      deductions: [
        ...(o.deductions ?? []).map((amountKobo, i) => ({
          label: `Loan ${i + 1}`,
          amountKobo,
          sources: [{ kind: "adjustment" as const, id: randomUUID() }],
        })),
        ...(o.setOffs ?? []).map((amountKobo, i) => ({
          label: `Set-off ${i + 1}`,
          amountKobo,
          sources: [{ kind: "adjustment" as const, id: randomUUID() }],
          uncappedOnFinal: true,
        })),
      ],
      carriedDeductionKobo: 0n,
    },
    NTA_2025_V2,
    { itfApplies: true, ...(o.finalPayslip ? { noDeductionCap: true } : {}) },
  );
}

const correction = (amount: Kobo): RunAdjustment => ({
  id: randomUUID(),
  workerId: randomUUID(),
  kind: "deduction",
  label: "Overpaid salary, September",
  amountKobo: amount,
  pensionable: false,
  taxable: false,
  instalmentNumber: 1,
  instalmentCount: 1,
  correctsPayslipId: randomUUID(),
  preTax: true,
  preTaxCapKobo: naira(300_000),
});

const leaveArrears = (amount: Kobo): EarningLine => ({
  code: "leave_deduction",
  label: "Unpaid leave, September, approved after posting",
  amountKobo: -amount,
  pensionable: true,
  nhfBase: true,
  taxable: true,
  sources: [],
  recovery: true,
});

describe("answer 3: the cap's base after same-year leave arrears", () => {
  it("caps a clawback at a third of earned pay after the arrears: ₦80,000 of ₦200,000", () => {
    const { earnings } = adjustmentLines([correction(naira(200_000))]);
    const s = slip(salary(REGULAR, [leaveArrears(naira(60_000)), ...earnings]));
    // ₦300,000 − ₦60,000 arrears = ₦240,000 earned; a third is ₦80,000. The clawback isn't in the
    // base: it takes ₦80,000 and ₦120,000 carries.
    expect(s.lines.find((l) => l.code === "leave_deduction")?.amountKobo).toBe(-naira(60_000));
    expect(s.lines.find((l) => l.code === "clawback")?.amountKobo).toBe(-naira(80_000));
    expect(s.carriedForwardKobo).toBe(naira(120_000));
    const cap = s.trace.find((t) => t.step === "deduction_cap")!;
    expect(cap.valueKobo).toBe(naira(80_000));
    expect(cap.inputs).toMatchObject({
      cap_base_kobo: naira(240_000).toString(),
      earned_before_recoveries_kobo: naira(300_000).toString(),
      leave_arrears_kobo: naira(60_000).toString(),
    });
  });

  it("keeps the ₦100,000 cap on a regular payslip without arrears", () => {
    const s = slip(salary(REGULAR), { deductions: [naira(150_000)] });
    expect(s.otherDeductionsKobo).toBe(naira(100_000));
    expect(s.carriedForwardKobo).toBe(naira(50_000));
    expect(s.flags).toContain("deduction_capped");
  });
});

describe("answers 3 and 5 (money review H1): a final payslip lifts the cap only for set-offs and corrections", () => {
  it("still caps an ad-hoc deduction on a final payslip at ₦100,000", () => {
    const s = slip(salary(REGULAR), { deductions: [naira(150_000)], finalPayslip: true });
    expect(s.otherDeductionsKobo).toBe(naira(100_000));
    expect(s.carriedForwardKobo).toBe(naira(50_000));
    expect(s.flags).toContain("deduction_capped");
    const cap = s.trace.find((t) => t.step === "deduction_cap")!;
    expect(cap.valueKobo).toBe(naira(100_000));
    expect(cap.inputs).toMatchObject({ final_payslip: "true" });
  });

  it("takes the whole ₦150,000 set-off under a signed agreement", () => {
    const s = slip(salary(REGULAR), { setOffs: [naira(150_000)], finalPayslip: true });
    expect(s.otherDeductionsKobo).toBe(naira(150_000));
    expect(s.carriedForwardKobo).toBe(0n);
    expect(s.flags).not.toContain("deduction_capped");
  });

  it("caps the ad-hoc deduction and not the set-off on the same final payslip", () => {
    const s = slip(salary(REGULAR), {
      deductions: [naira(150_000)],
      setOffs: [naira(120_000)],
      finalPayslip: true,
    });
    const line = (label: string) => s.lines.find((l) => l.label === label)?.amountKobo;
    expect(line("Loan 1")).toBe(naira(100_000));
    expect(line("Set-off 1")).toBe(naira(120_000));
    expect(s.carriedForwardKobo).toBe(naira(50_000));
  });

  it("keeps a set-off under the cap on a payslip that isn't final", () => {
    const s = slip(salary(REGULAR), { setOffs: [naira(150_000)] });
    expect(s.otherDeductionsKobo).toBe(naira(100_000));
    expect(s.flags).toContain("deduction_capped");
  });

  it("marks set-offs and corrections, never other adjustments, as outside the cap on a final payslip", () => {
    const base = { ...correction(naira(1_000)), preTax: false };
    const { deductions } = adjustmentLines([
      { ...base, id: randomUUID(), correctsPayslipId: null, setOff: true },
      { ...base, id: randomUUID(), correctsPayslipId: randomUUID(), priorTaxYear: 2025 },
      { ...base, id: randomUUID(), correctsPayslipId: null },
    ]);
    expect(deductions.map((d) => d.uncappedOnFinal === true)).toEqual([true, true, false]);
  });

  it("never takes net pay below ₦0: what doesn't fit is left over", () => {
    const s = slip(salary(REGULAR), { setOffs: [naira(400_000)], finalPayslip: true });
    const netBefore = s.grossKobo - s.payeKobo - s.pensionEmployeeKobo - s.nhfKobo;
    expect(s.netKobo).toBe(0n);
    expect(s.otherDeductionsKobo).toBe(netBefore);
    expect(s.carriedForwardKobo).toBe(naira(400_000) - netBefore);
  });

  it("takes a whole clawback on a final payslip, up to what the pay can bear", () => {
    const { earnings } = adjustmentLines([correction(naira(200_000))]);
    const s = slip(salary(REGULAR, earnings), { finalPayslip: true });
    expect(s.lines.find((l) => l.code === "clawback")?.amountKobo).toBe(-naira(200_000));
    expect(s.carriedForwardKobo).toBe(0n);
  });
});

describe("answer 4: the 3-month window to the deducting run's pay date", () => {
  it("measures calendar months back from the pay date, the day clamped", () => {
    expect(overpaymentTooOld("2026-08-25", "2026-11-25", 3)).toBe(false);
    expect(overpaymentTooOld("2026-08-24", "2026-11-25", 3)).toBe(true);
    expect(overpaymentTooOld("2026-02-28", "2026-05-31", 3)).toBe(false);
    expect(overpaymentTooOld("2026-02-27", "2026-05-31", 3)).toBe(true);
  });

  const lot = (overpaidOn: string, n: number) => ({ overpaidOn, kobo: naira(n) });
  const slipOf = (o: Partial<LotSlip> & { carriedForwardKobo: Kobo }): LotSlip => ({
    settledKobo: 0n,
    writtenOffKobo: 0n,
    corrections: [],
    ...o,
  });

  it("follows carried lots, a settlement paying the newest overpayment first", () => {
    const lots = outstandingCorrectionLots([
      slipOf({ corrections: [lot("2026-08-31", 200)], carriedForwardKobo: naira(200) }),
      slipOf({
        settledKobo: naira(50),
        corrections: [lot("2026-09-30", 100)],
        carriedForwardKobo: naira(250),
      }),
    ]);
    expect(lots).toEqual([lot("2026-08-31", 150), lot("2026-09-30", 100)]);
    // A run paid 15 Dec measures from 15 Sep: August's ₦150 is written off, September's stays.
    const off = windowWriteOff(lots, "2026-12-15", 3);
    expect(off.writtenOffKobo).toBe(naira(150));
    expect(off.expired).toEqual([lot("2026-08-31", 150)]);
  });

  it("pays the balance's other parts (a loan) before any overpayment (worker-favouring)", () => {
    const lots = outstandingCorrectionLots([
      // ₦300 carried: ₦200 of it an August overpayment, ₦100 a loan.
      slipOf({ corrections: [lot("2026-08-31", 200)], carriedForwardKobo: naira(300) }),
      slipOf({ settledKobo: naira(150), carriedForwardKobo: naira(150) }),
    ]);
    expect(lots).toEqual([lot("2026-08-31", 150)]);
  });

  it("removes a written-off lot, oldest first, and trims to what the next run brings in", () => {
    const slips = [
      slipOf({
        corrections: [lot("2026-08-31", 100), lot("2026-09-30", 100)],
        carriedForwardKobo: naira(200),
      }),
      slipOf({ writtenOffKobo: naira(100), carriedForwardKobo: naira(100) }),
    ];
    expect(outstandingCorrectionLots(slips)).toEqual([lot("2026-09-30", 100)]);
    expect(outstandingCorrectionLots(slips, naira(40))).toEqual([lot("2026-09-30", 40)]);
    expect(outstandingCorrectionLots(slips, 0n)).toEqual([]);
  });

  it("carries what a correction's lines didn't take", () => {
    expect(correctionCarried(naira(200), [-naira(80)])).toBe(naira(120));
    expect(correctionCarried(naira(200), [-naira(80), naira(120)])).toBe(0n);
    expect(correctionCarried(naira(200), [-naira(250)])).toBe(0n);
  });
});

describe("answer 5: what is left of a loan or advance to set off", () => {
  const row = (o: Partial<SeriesRow> & { seriesId: string; instalmentNumber: number }) => ({
    id: randomUUID(),
    kind: "deduction" as const,
    label: "Loan",
    amountKobo: naira(10_000),
    instalmentCount: 5,
    createdAt: `2026-0${o.instalmentNumber}-28T10:00:00Z`,
    setOffSeriesId: null,
    setOffInstalments: null,
    standing: true,
    ...o,
  });

  it("counts instalments on standing runs once each and prices the rest at the last instalment", () => {
    const left = seriesLeft([
      row({ seriesId: "s", instalmentNumber: 1 }),
      row({ seriesId: "s", instalmentNumber: 2, amountKobo: naira(12_000) }),
      // A re-run of instalment 2 after a reversal counts once.
      row({ seriesId: "s", instalmentNumber: 2, amountKobo: naira(12_000) }),
      // A reversed run's instalment 3 doesn't count.
      row({ seriesId: "s", instalmentNumber: 3, standing: false }),
    ]);
    expect(left).toEqual([
      {
        seriesId: "s",
        label: "Loan",
        instalmentKobo: naira(12_000),
        instalmentCount: 5,
        onRuns: 2,
        setOff: 0,
        left: 3,
        amountKobo: naira(36_000),
      },
    ]);
  });

  it("leaves out one-off deductions, earnings, finished series and series already set off", () => {
    const left = seriesLeft([
      row({ seriesId: "one", instalmentNumber: 1, instalmentCount: 1 }),
      row({ seriesId: "earning", instalmentNumber: 1, kind: "earning" }),
      row({ seriesId: "done", instalmentNumber: 1, instalmentCount: 2 }),
      row({ seriesId: "done", instalmentNumber: 2, instalmentCount: 2 }),
      row({ seriesId: "set", instalmentNumber: 1 }),
      row({
        seriesId: "final",
        instalmentNumber: 1,
        instalmentCount: 1,
        setOffSeriesId: "set",
        setOffInstalments: 4,
      }),
    ]);
    expect(left).toEqual([]);
  });

  it("counts a set-off on a reversed run as not made", () => {
    const left = seriesLeft([
      row({ seriesId: "set", instalmentNumber: 1 }),
      row({
        seriesId: "final",
        instalmentNumber: 1,
        instalmentCount: 1,
        setOffSeriesId: "set",
        setOffInstalments: 4,
        standing: false,
      }),
    ]);
    expect(left.map((l) => [l.seriesId, l.left, l.amountKobo])).toEqual([
      ["set", 4, naira(40_000)],
    ]);
  });

  it("labels the set-off and matches the agreement to the debt", () => {
    expect(seriesSetOffLabel("Loan", 1)).toBe("Set-off: Loan, 1 instalment left");
    expect(seriesSetOffLabel("Salary advance", 3)).toBe(
      "Set-off: Salary advance, 3 instalments left",
    );
    expect(seriesSetOffLabel("x".repeat(90), 2)).toHaveLength(80);
    expect(agreementFits("loan", true)).toBe(true);
    expect(agreementFits("advance", true)).toBe(true);
    expect(agreementFits("property", true)).toBe(false);
    expect(agreementFits("property", false)).toBe(true);
    expect(agreementFits("loan", false)).toBe(false);
  });
});

describe("Lira work answer 1: final pay is due on the last day", () => {
  it("is due on the worker's end date and late when the run pays after it", () => {
    expect(finalPayDue(null, "2026-12-17")).toBeNull();
    expect(finalPayDue("2026-12-17", "2026-12-17")).toEqual({ dueOn: "2026-12-17", late: false });
    expect(finalPayDue("2026-12-10", "2026-12-17")).toEqual({ dueOn: "2026-12-10", late: true });
    expect(finalPayDue("2026-12-20", "2026-12-17")).toEqual({ dueOn: "2026-12-20", late: false });
  });
});

describe("answer 4: the carried ledger shows a write-off, not a mismatch", () => {
  it("adds nothing when the payslip wrote off what it didn't take", () => {
    const base = { workerId: "w", periodEnd: "", approvedAt: "" };
    const [ledger] = carriedLedgers([
      {
        ...base,
        runId: "oct",
        periodStart: "2026-10-01",
        payDate: "2026-10-28",
        settledKobo: 0n,
        carriedForwardKobo: naira(200),
      },
      {
        ...base,
        runId: "jan",
        periodStart: "2027-01-01",
        payDate: "2027-01-28",
        settledKobo: naira(50),
        writtenOffKobo: naira(150),
        carriedForwardKobo: 0n,
      },
    ]);
    const jan = ledger!.entries[1]!;
    expect(jan).toMatchObject({ writtenOffKobo: naira(150), addedKobo: 0n, mismatch: false });
    expect(ledger!.balanceKobo).toBe(0n);
  });
});

describe("follow-up answer 6: a rotation's unworked days are a wage adjustment", () => {
  // ₦30,000 of unworked days on a ₦300,000 salary, split 5:3:2 as the engine does.
  const adjustment = (): EarningLine[] => {
    const [basic, housing, transport] = allocateKobo(naira(30_000), [5n, 3n, 2n]);
    return (
      [
        ["basic", basic!],
        ["housing", housing!],
        ["transport", transport!],
      ] as const
    ).map(([part, amount]) => ({
      code: "leave_deduction",
      label: `${ROTATION_WAGE_ADJUSTMENT_LABEL}, 7 Oct (1 day), ${part}`,
      amountKobo: -amount,
      pensionable: true,
      nhfBase: part === "basic",
      taxable: true,
      sources: [],
    }));
  };

  it("reduces gross earned before PAYE and pension, as unpaid leave does", () => {
    const plain = slip(salary(REGULAR));
    const s = slip(salary(REGULAR, adjustment()));
    expect(s.grossKobo).toBe(naira(270_000));
    // Pension is 8% of the pensionable pay left: ₦21,600, not ₦24,000.
    expect(s.pensionEmployeeKobo).toBe(naira(21_600));
    expect(s.payeKobo).toBeLessThan(plain.payeKobo);
    expect(s.otherDeductionsKobo).toBe(0n);
  });

  it("sits outside the one-third cap and lowers its base, like same-year unpaid leave", () => {
    const s = slip(salary(REGULAR, adjustment()), { deductions: [naira(150_000)] });
    // ₦270,000 earned; a third is ₦90,000 for the loan, and the ₦30,000 adjustment isn't in it.
    expect(s.otherDeductionsKobo).toBe(naira(90_000));
    expect(s.carriedForwardKobo).toBe(naira(60_000));
    const cap = s.trace.find((t) => t.step === "deduction_cap")!;
    expect(cap.valueKobo).toBe(naira(90_000));
    expect(cap.inputs.cap_base_kobo).toBe(naira(270_000).toString());
  });

  it("knows both the new label and the one posted before LW.1", () => {
    expect(isRotationAdjustmentLabel("Wage adjustment: unworked days, 7 Oct (1 day), basic")).toBe(
      true,
    );
    expect(isRotationAdjustmentLabel("Unapproved days off on the rotation, 7 Oct (1 day)")).toBe(
      true,
    );
    expect(isRotationAdjustmentLabel("Unpaid leave, 7 Oct (1 day), basic")).toBe(false);
  });
});

describe("owner decision (4 Dec 2026): earlier-year leave arrears come off the cap's base too", () => {
  const earlierArrears = (amount: Kobo) => ({
    code: "leave_arrears" as const,
    label: "Unpaid leave, December 2025, recovered after tax",
    amountKobo: amount,
    sources: [] as DeductionLine["sources"],
  });
  const withDeductions = (
    earnings: EarningLine[],
    deductions: DeductionLine[],
  ) =>
    grossToNet(
      {
        employmentType: "permanent",
        earnings,
        nhfOptIn: false,
        annualRentKobo: 0n,
        deductions,
        carriedDeductionKobo: 0n,
      },
      NTA_2025_V2,
      { itfApplies: true },
    );

  it("takes the arrears in full after tax, outside the cap, and caps a loan on what is left", () => {
    const s = withDeductions(salary(REGULAR), [
      earlierArrears(naira(90_000)),
      { label: "Loan", amountKobo: naira(150_000), sources: [] },
    ]);
    // ₦300,000 − ₦90,000 = ₦210,000; a third is ₦70,000 for the loan, ₦80,000 carries.
    expect(s.lines.find((l) => l.code === "leave_arrears")?.amountKobo).toBe(naira(90_000));
    expect(s.otherDeductionsKobo).toBe(naira(160_000));
    expect(s.carriedForwardKobo).toBe(naira(80_000));
    const cap = s.trace.find((t) => t.step === "deduction_cap")!;
    expect(cap.valueKobo).toBe(naira(70_000));
    expect(cap.inputs).toMatchObject({
      cap_base_kobo: naira(210_000).toString(),
      leave_arrears_kobo: "0",
      earlier_year_leave_arrears_kobo: naira(90_000).toString(),
    });
    // Arrears lines keep the order they were given in.
    expect(s.lines.filter((l) => l.kind === "deduction").map((l) => l.label)).toEqual([
      "Unpaid leave, December 2025, recovered after tax",
      "Loan",
    ]);
  });

  it("counts same-year and earlier-year arrears on one payslip: a clawback gets ₦70,000", () => {
    const { earnings } = adjustmentLines([correction(naira(200_000))]);
    const s = withDeductions(salary(REGULAR, [leaveArrears(naira(60_000)), ...earnings]), [
      earlierArrears(naira(30_000)),
    ]);
    // ₦300,000 − ₦60,000 same-year − ₦30,000 earlier-year = ₦210,000; a third is ₦70,000.
    expect(s.lines.find((l) => l.code === "leave_deduction")?.amountKobo).toBe(-naira(60_000));
    expect(s.lines.find((l) => l.code === "clawback")?.amountKobo).toBe(-naira(70_000));
    expect(s.lines.find((l) => l.code === "leave_arrears")?.amountKobo).toBe(naira(30_000));
    expect(s.carriedForwardKobo).toBe(naira(130_000));
    const cap = s.trace.find((t) => t.step === "deduction_cap")!;
    expect(cap.valueKobo).toBe(naira(70_000));
    expect(cap.inputs).toMatchObject({
      cap_base_kobo: naira(210_000).toString(),
      leave_arrears_kobo: naira(60_000).toString(),
      earlier_year_leave_arrears_kobo: naira(30_000).toString(),
    });
  });

  it("takes the arrears before a carried deduction when net pay is short (Claude default, 4 Dec 2026)", () => {
    const run = (arrears: Kobo, carried: Kobo) =>
      grossToNet(
        {
          employmentType: "permanent",
          earnings: salary(REGULAR),
          nhfOptIn: false,
          annualRentKobo: 0n,
          deductions: arrears > 0n ? [earlierArrears(arrears)] : [],
          carriedDeductionKobo: carried,
        },
        NTA_2025_V2,
        { itfApplies: true },
      );
    const plain = run(0n, 0n);
    const netBefore = plain.grossKobo - plain.payeKobo - plain.pensionEmployeeKobo - plain.nhfKobo;
    // The arrears leave ₦10,000 of net pay; a ₦50,000 carried deduction gets only that.
    const arrears = netBefore - naira(10_000);
    const s = run(arrears, naira(50_000));
    expect(s.lines.find((l) => l.code === "leave_arrears")?.amountKobo).toBe(arrears);
    expect(s.lines.find((l) => l.code === "carried_deduction")?.amountKobo).toBe(naira(10_000));
    expect(s.netKobo).toBe(0n);
    expect(s.carriedForwardKobo).toBe(naira(40_000));
    // Taken first, though the payslip still lists the carried deduction above the arrears.
    expect(s.lines.filter((l) => l.kind === "deduction").map((l) => l.code)).toEqual([
      "carried_deduction",
      "leave_arrears",
    ]);
  });

  it("fixes the cap on what the arrears actually took when net pay can't bear them all", () => {
    const s = withDeductions(salary(REGULAR), [
      earlierArrears(naira(400_000)),
      { label: "Loan", amountKobo: naira(10_000), sources: [] },
    ]);
    const netBefore = s.grossKobo - s.payeKobo - s.pensionEmployeeKobo - s.nhfKobo;
    expect(s.netKobo).toBe(0n);
    expect(s.lines.find((l) => l.code === "leave_arrears")?.amountKobo).toBe(netBefore);
    const cap = s.trace.find((t) => t.step === "deduction_cap")!;
    expect(cap.inputs.cap_base_kobo).toBe((naira(300_000) - netBefore).toString());
    expect(cap.valueKobo).toBe((naira(300_000) - netBefore) / 3n);
    // Nothing is left for the loan: it carries with the arrears' rest.
    expect(s.carriedForwardKobo).toBe(naira(400_000) - netBefore + naira(10_000));
  });
});
