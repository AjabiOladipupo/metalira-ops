/**
 * Slice PR.1 (owner, 13 Dec 2026: "Discard them too"): which adjustments on a discarded regular
 * draft come back on the period's next run (standing records, under create_payroll_run's own
 * conditions, review L1), which won't, and which are added again by hand.
 */
import { describe, expect, it } from "vitest";

import {
  addAgainRows,
  discardFate,
  notBackRows,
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
  employedInPeriod: true,
  seriesSetOff: false,
  offCycle: null,
};

const loan: DiscardedAdjustment = {
  ...base,
  id: "l",
  kind: "deduction",
  label: "Loan repayment",
  amountKobo: 1_000_000n,
  instalmentNumber: 2,
  instalmentCount: 3,
  previousInstalmentPosted: true,
};

describe("discardFate", () => {
  it("brings back standing records only", () => {
    // A one-off added on the draft: added again by hand.
    expect(discardFate(base)).toEqual({ fate: "add_again" });
    // The next instalment of a loan whose earlier instalment a posted run paid: comes back.
    expect(discardFate(loan)).toEqual({ fate: "comes_back" });
    // A recurring item first added on this draft (instalment 1): added again.
    expect(discardFate({ ...base, instalmentNumber: 1, instalmentCount: 6 }).fate).toBe(
      "add_again",
    );
    // An instalment carried by hand while the earlier one isn't posted: added again.
    expect(
      discardFate({
        ...base,
        instalmentNumber: 3,
        instalmentCount: 3,
        previousInstalmentPosted: false,
      }).fate,
    ).toBe("add_again");
    // A reversed run's item, copied when the period's run was prepared: comes back.
    expect(discardFate({ ...base, fromReversedRun: true }).fate).toBe("comes_back");
  });

  it("applies create_payroll_run's conditions (review L1)", () => {
    // The worker left before the period: not copied.
    expect(discardFate({ ...loan, employedInPeriod: false })).toEqual({
      fate: "wont_come_back",
      reason: "worker_left",
    });
    expect(discardFate({ ...base, fromReversedRun: true, employedInPeriod: false })).toEqual({
      fate: "wont_come_back",
      reason: "worker_left",
    });
    // A set-off on a standing final-pay run: the rest of the loan is on the final pay.
    expect(discardFate({ ...loan, seriesSetOff: true })).toEqual({
      fate: "wont_come_back",
      reason: "final_pay",
    });
    // Moved to the worker's final-pay draft of the period.
    expect(discardFate({ ...loan, offCycle: { reason: "final_pay", status: "draft" } })).toEqual({
      fate: "wont_come_back",
      reason: "final_pay",
    });
    // A one-off from a reversed run moves to a missed-worker draft too.
    expect(
      discardFate({
        ...base,
        fromReversedRun: true,
        offCycle: { reason: "missed_worker", status: "draft" },
      }),
    ).toEqual({ fate: "wont_come_back", reason: "off_cycle" });
    // A later instalment stays on the regular run beside a missed-worker draft.
    expect(
      discardFate({ ...loan, offCycle: { reason: "missed_worker", status: "draft" } }),
    ).toEqual({ fate: "comes_back" });
    // A posted final pay already paid the worker's period: the instalment isn't carried.
    expect(discardFate({ ...loan, offCycle: { reason: "final_pay", status: "released" } })).toEqual(
      { fate: "wont_come_back", reason: "final_pay" },
    );
    // In review it neither moves nor drops: it comes back on the regular run.
    expect(discardFate({ ...loan, offCycle: { reason: "final_pay", status: "review" } })).toEqual({
      fate: "comes_back",
    });
  });

  it("splits a draft's adjustments and names those to add again or that won't come back", () => {
    const bonus = { ...base, id: "b" };
    const bonus2 = { ...base, id: "b2" };
    const fine = {
      ...base,
      id: "d",
      kind: "deduction" as const,
      label: "Uniform",
      amountKobo: 500_000n,
    };
    const left = { ...loan, id: "gone", employedInPeriod: false };
    const s = summariseDiscard([loan, bonus, bonus2, fine, left]);
    expect(s.comesBack.map((a) => a.id)).toEqual(["l"]);
    expect(s.addAgain.map((a) => a.id)).toEqual(["b", "b2", "d"]);
    expect(s.notBack.map((n) => [n.item.id, n.reason])).toEqual([["gone", "worker_left"]]);
    const naira = (a: DiscardedAdjustment) => `₦${(a.amountKobo / 100n).toString()}`;
    expect(addAgainRows(s.addAgain, naira)).toEqual([
      { label: "Add again: Christmas bonus · Musa Ibrahim", after: "₦25000" },
      { label: "Add again: Christmas bonus · Musa Ibrahim (2)", after: "₦25000" },
      { label: "Add again: Uniform · Musa Ibrahim", after: "−₦5000" },
    ]);
    expect(notBackRows(s.notBack, naira)).toEqual([
      {
        label: "Won't come back (worker left): Loan repayment · Musa Ibrahim (instalment 2 of 3)",
        after: "−₦10000",
      },
    ]);
    expect(notBackRows([{ item: loan, reason: "final_pay" }], naira)[0]!.label).toBe(
      "Won't come back (paid on the final pay): Loan repayment · Musa Ibrahim (instalment 2 of 3)",
    );
  });
});
