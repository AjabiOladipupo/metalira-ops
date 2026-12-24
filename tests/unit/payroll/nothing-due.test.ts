/** Slice PS.2: who a monthly run leaves off because they left and nothing is due either way. */
import { describe, expect, it } from "vitest";

import { describeAnomaly } from "@/lib/payroll/anomaly-text";
import type { EarningsResult } from "@/lib/payroll/earnings";
import type { PayslipResult } from "@/lib/payroll/contract";
import {
  nothingDue,
  nothingDueRows,
  nothingDueSentence,
  type NothingDueCheck,
} from "@/lib/payroll/nothing-due";

const line = (amountKobo: bigint) =>
  ({ code: "paye", kind: "statutory", label: "PAYE", amountKobo, sources: [] }) as never;
const payslip = (over: Partial<PayslipResult> = {}) =>
  ({
    lines: [line(0n)],
    grossKobo: 0n,
    netKobo: 0n,
    employerCostKobo: 0n,
    carriedForwardKobo: 0n,
    ...over,
  }) as PayslipResult;
const earnings = (over: Partial<EarningsResult> = {}) => ({ lines: [], ...over }) as EarningsResult;
const gone: NothingDueCheck = {
  endDate: "2026-11-19",
  periodStart: "2026-11-20",
  payslip: payslip(),
  earnings: earnings(),
  adjustments: 0,
  carriedKobo: 0n,
  leaveCorrections: false,
  warnings: ["net_change", "no_opening_balance", "paye_overwithheld", "roster_pattern_unknown"],
};

describe("nothingDue", () => {
  it("is somebody who left before the cycle, with nothing at all worked out for them", () => {
    expect(nothingDue(gone)).toBe(true);
  });

  it.each<[string, Partial<NothingDueCheck>]>([
    ["still employed", { endDate: null }],
    ["their last day in the cycle", { endDate: "2026-11-20" }],
    ["couldn't be worked out", { payslip: null }],
    ["an item on the run", { adjustments: 1 }],
    ["a balance brought in", { carriedKobo: 1n }],
    ["a balance carried on", { payslip: payslip({ carriedForwardKobo: 1n }) }],
    ["leave decided late", { leaveCorrections: true }],
    ["an unpaid day", { earnings: earnings({ lines: [{} as never] }) }],
    ["leave to take back", { earnings: earnings({ deductions: [{} as never] }) }],
    ["an amount on a line", { payslip: payslip({ lines: [line(1n)] }) }],
    ["an employer cost", { payslip: payslip({ employerCostKobo: 1n }) }],
    ["salary paid past their last day", { warnings: ["paid_after_leaving"] }],
    ["tax still to take", { warnings: ["paye_not_withheld"] }],
    ["a day with no pay rate", { warnings: ["no_pay_rate"] }],
    ["days owed after being paid outside", { warnings: ["net_change", "paid_here_again"] }],
    ["a loan to look at", { warnings: ["recurring_not_carried" as never] }],
  ])("isn't somebody with %s", (_what, over) => {
    expect(nothingDue({ ...gone, ...over })).toBe(false);
  });
});

it("the warning says what was paid, what the rules allow, and that nothing is taken", () => {
  const said = describeAnomaly(
    "paid_after_leaving",
    { paid_to: "2026-11-19", last_day: "2026-10-30" },
    "Musa Ade",
  );
  expect(said.title).toBe("Paid to 19 Nov 2026, last day 30 Oct 2026 · Musa Ade");
  expect(said.body).toContain("This run takes nothing back.");
  expect(said.body).not.toContain("already corrected");
  const part = describeAnomaly(
    "paid_after_leaving",
    { paid_to: "2026-11-19", last_day: "2026-10-30", naira: "1,000", kobo: 0 },
    "Musa Ade",
  );
  expect(part.body).toContain("₦1,000.00 already corrected on these payslips.");
  expect(said.body).toContain("Correct a released payslip");
});

describe("what a preview says", () => {
  const people = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      workerId: String(i),
      name: `Musa Ade${i}`,
      staffId: `S-${i}`,
      endDate: "2026-11-19",
      waitingDays: 0,
      runningItem: false,
    }));

  it("names everybody, up to 50", () => {
    expect(nothingDueRows([])).toEqual([]);
    expect(nothingDueRows(people(1))).toEqual([
      { label: "Left, nothing due: 1 person", after: "Musa Ade0 (S-0, last day 19 Nov 2026)" },
    ]);
    expect(
      nothingDueRows([{ ...people(1)[0]!, waitingDays: 2, runningItem: true }])[0]!.after,
    ).toBe(
      "Musa Ade0 (S-0, last day 19 Nov 2026; has 2 days waiting for approval, a loan or recurring item still running)",
    );
    expect(nothingDueRows(people(53))[0]!.after).toMatch(/ and 3 more on the run page$/);
    expect(nothingDueSentence([])).toBe("");
    expect(nothingDueSentence(people(3))).toBe(" Left, nothing due: 3 people, not on this run.");
  });
});
