/**
 * Slice 3.2: expenses repaid on a payslip (the accountant's answers of 24 Dec 2026, as the owner
 * reported them; docs/RULES_NIGERIA.md "Expenses repaid to employees"). One test pins each: net pay
 * grows by the expense and nothing else moves, so no PAYE, pension, NHF, NSITF, ITF or gross, and the
 * one-third limit on deductions is worked out on wages without it.
 */
import { describe, expect, it } from "vitest";

import { grossToNet } from "@/lib/payroll/gross-to-net";
import { parsePayslipView } from "@/lib/payroll/payslip-view";
import { NTA_2025_V2 } from "@/lib/payroll/rule-set";
import { resultsPayload, runTotals, withExpenses } from "@/lib/payroll/run";

const earning = (code: "basic" | "housing" | "transport", amountKobo: bigint) => ({
  code,
  label: code,
  amountKobo,
  pensionable: true,
  nhfBase: code === "basic",
  taxable: true,
  sources: [{ kind: "pay_rate" as const, id: "r", from: "2026-12-01", to: "2026-12-31" }],
});

/** ₦500,000 a month with NHF, and a loan bigger than a third of it. */
const slip = grossToNet(
  {
    employmentType: "permanent",
    earnings: [
      earning("basic", 30_000_000n),
      earning("housing", 15_000_000n),
      earning("transport", 5_000_000n),
    ],
    nhfOptIn: true,
    nhfNumberOnFile: true,
    annualRentKobo: 0n,
    deductions: [
      {
        code: "deduction",
        label: "Loan",
        amountKobo: 30_000_000n,
        sources: [{ kind: "adjustment", id: "a" }],
      },
    ],
    carriedDeductionKobo: 0n,
  },
  NTA_2025_V2,
  { itfApplies: true, ruleSetId: "v2" },
);
const claim = {
  claimId: "c",
  amountKobo: 45_000_000n,
  spentOn: "2026-12-02",
  what: "Transport",
};
const paid = withExpenses(slip, [claim]);

describe("expenses repaid on a payslip", () => {
  it("adds to net pay only", () => {
    expect(paid.netKobo).toBe(slip.netKobo + claim.amountKobo);
    expect(paid.expensesKobo).toBe(claim.amountKobo);
    expect(paid.grossKobo).toBe(slip.grossKobo);
    expect(paid.payeKobo).toBe(slip.payeKobo);
    expect(paid.pensionEmployeeKobo).toBe(slip.pensionEmployeeKobo);
    expect(paid.pensionEmployerKobo).toBe(slip.pensionEmployerKobo);
    expect(paid.nsitfKobo).toBe(slip.nsitfKobo);
    expect(paid.employerCostKobo).toBe(slip.employerCostKobo);
  });

  it("is left out of ITF", () => {
    expect(slip.itfKobo).toBe(500_000n);
    expect(paid.itfKobo).toBe(slip.itfKobo);
  });

  it("is left out of NHF", () => {
    expect(slip.nhfKobo).toBe(750_000n);
    expect(paid.nhfKobo).toBe(slip.nhfKobo);
  });

  it("is left out of monthly wages for the one-third limit on deductions", () => {
    // A third of ₦500,000, not of ₦950,000: the rest of the loan is carried, none taken from the expense.
    expect(slip.otherDeductionsKobo).toBe(16_666_666n);
    expect(paid.otherDeductionsKobo).toBe(slip.otherDeductionsKobo);
    expect(paid.carriedForwardKobo).toBe(slip.carriedForwardKobo);
  });

  it("changes nothing when there is no claim", () => {
    expect(withExpenses(slip, [])).toBe(slip);
  });

  it("is its own line, neither taxable nor pensionable, naming its claim once", () => {
    const line = paid.lines.at(-1)!;
    expect(line).toMatchObject({
      code: "expense_repaid",
      kind: "reimbursement",
      taxable: false,
      pensionable: false,
      amountKobo: claim.amountKobo,
      sources: [{ kind: "expense_claim", id: "c", on: "2026-12-02" }],
    });
    const worker = {
      workerId: "w",
      employmentType: "permanent" as const,
      taxState: null,
      pfaName: null,
      earnings: {
        lines: [],
        trace: [],
        flags: [],
        payRateIds: [],
        days: { cycle: 31, rostered: 0, employedRostered: 0, leaveDeducted: 0 },
      },
      payslip: paid,
    };
    const payload = resultsPayload(
      { start: "2026-12-01", end: "2026-12-31" },
      [worker] as never,
      [],
      true,
    );
    expect(payload.payslips[0]).toMatchObject({ expenses_kobo: "45000000" });
    expect(payload.totals.net_kobo).toBe(runTotals([paid]).netKobo.toString());
    expect(payload.totals.gross_kobo).toBe(slip.grossKobo.toString());
  });

  it("reads back on the payslip apart from earnings and deductions", () => {
    const raw = {
      payslip_id: "00000000-0000-4000-8000-000000000001",
      run_id: "00000000-0000-4000-8000-000000000002",
      worker_id: "00000000-0000-4000-8000-000000000003",
      run_status: "released",
      period_start: "2026-12-01",
      period_end: "2026-12-31",
      pay_date: "2026-12-28",
      currency: "NGN",
      gross_kobo: "1000",
      paye_kobo: "0",
      pension_employee_kobo: "0",
      pension_employer_kobo: "0",
      nhf_kobo: "0",
      other_deductions_kobo: "0",
      net_kobo: "1500",
      carried_forward_kobo: "0",
      nsitf_kobo: "0",
      itf_kobo: "0",
      employment_type: "permanent",
      tax_state: null,
      pfa_name: null,
      rule_set_name: null,
      organisation: { name: "A", legal_name: null, address: null, logo_path: null },
      worker: {
        first_name: "A",
        last_name: "B",
        staff_id: "1",
        job_title: null,
        bank_name: null,
        bank_account_last4: null,
        rsa_pin_last4: null,
      },
      annual_rent_kobo: null,
      lines: [
        { position: 1, code: "basic", kind: "earning", label: "Basic", amount_kobo: "1000" },
        {
          position: 2,
          code: "expense_repaid",
          kind: "reimbursement",
          label: "Expenses repaid: Meals",
          amount_kobo: "500",
        },
      ],
      year_to_date: {
        year: 2026,
        payslips: 1,
        gross_kobo: "1000",
        paye_kobo: "0",
        pension_employee_kobo: "0",
        nhf_kobo: "0",
        net_kobo: "1500",
      },
      document: null,
    };
    const view = parsePayslipView(raw);
    expect(view.earned).toHaveLength(1);
    expect(view.repaid).toEqual([
      { code: "expense_repaid", label: "Expenses repaid: Meals", amountKobo: 500n },
    ]);
    expect(() => parsePayslipView({ ...raw, net_kobo: "1400" })).toThrow();
  });
});
