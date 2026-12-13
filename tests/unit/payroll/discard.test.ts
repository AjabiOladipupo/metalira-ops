/**
 * Slice PR.1 (owner, 13 Dec 2026: "Discard them too"): which adjustments on a discarded regular
 * draft come back on the period's next run (standing records) and which are added again by hand.
 */
import { describe, expect, it } from "vitest";

import {
  addAgainRows,
  discardFate,
  summariseDiscard,
  type DiscardedAdjustment,
} from "@/lib/payroll/discard";

const base: DiscardedAdjustment = {
  id: "x",
  workerName: "Musa Ibrahim",
  kind: "earning",
  label: "Christmas bonus",
  amountKobo: 2_500_000n,
  instalmentNumber: 1,
  instalmentCount: 1,
  fromReversedRun: false,
  previousInstalmentPosted: false,
};

describe("discardFate", () => {
  it("brings back standing records only", () => {
    // A one-off added on the draft: added again by hand.
    expect(discardFate(base)).toBe("add_again");
    // The next instalment of a loan whose earlier instalment a posted run paid: comes back.
    expect(
      discardFate({
        ...base,
        kind: "deduction",
        label: "Loan repayment",
        instalmentNumber: 2,
        instalmentCount: 3,
        previousInstalmentPosted: true,
      }),
    ).toBe("comes_back");
    // A recurring item first added on this draft (instalment 1): added again.
    expect(discardFate({ ...base, instalmentNumber: 1, instalmentCount: 6 })).toBe("add_again");
    // An instalment carried by hand while the earlier one isn't posted: added again.
    expect(
      discardFate({
        ...base,
        instalmentNumber: 3,
        instalmentCount: 3,
        previousInstalmentPosted: false,
      }),
    ).toBe("add_again");
    // A reversed run's item, copied when the period's run was prepared: comes back.
    expect(discardFate({ ...base, fromReversedRun: true })).toBe("comes_back");
  });

  it("splits a draft's adjustments and names those to add again", () => {
    const loan = {
      ...base,
      id: "l",
      kind: "deduction" as const,
      label: "Loan repayment",
      amountKobo: 1_000_000n,
      instalmentNumber: 2,
      instalmentCount: 3,
      previousInstalmentPosted: true,
    };
    const bonus = { ...base, id: "b" };
    const bonus2 = { ...base, id: "b2" };
    const fine = {
      ...base,
      id: "d",
      kind: "deduction" as const,
      label: "Uniform",
      amountKobo: 500_000n,
    };
    const s = summariseDiscard([loan, bonus, bonus2, fine]);
    expect(s.comesBack.map((a) => a.id)).toEqual(["l"]);
    expect(s.addAgain.map((a) => a.id)).toEqual(["b", "b2", "d"]);
    const rows = addAgainRows(s.addAgain, (a) => `₦${(a.amountKobo / 100n).toString()}`);
    expect(rows).toEqual([
      { label: "Add again: Christmas bonus · Musa Ibrahim", after: "₦25000" },
      { label: "Add again: Christmas bonus · Musa Ibrahim (2)", after: "₦25000" },
      { label: "Add again: Uniform · Musa Ibrahim", after: "−₦5000" },
    ]);
    expect(
      addAgainRows([{ ...base, instalmentNumber: 1, instalmentCount: 6 }], () => "₦1")[0]!.label,
    ).toBe("Add again: Christmas bonus · Musa Ibrahim (instalment 1 of 6)");
  });
});
