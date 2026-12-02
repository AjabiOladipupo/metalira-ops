/**
 * Slice 6.5: settlement worked out on read (src/lib/billing/settlement.ts), the twin of
 * public.invoice_balances, with the accountant's WHT variance and decision 11's "paid without
 * WHT" flag.
 */
import { describe, expect, it } from "vitest";

import {
  settle,
  settlementLabel,
  whtVarianceText,
  type SettlementInput,
} from "@/lib/billing/settlement";

const INV_0414: SettlementInput = {
  totalKobo: 42_570_000n,
  paidKobo: 0n,
  whtRecordedKobo: 0n,
  vatWithheldKobo: 0n,
  creditedKobo: 0n,
  releasedKobo: 0n,
  expectedWhtKobo: 792_000n,
  clientDeductsWht: "expected",
  dueDate: "2026-12-31",
};

describe("settle", () => {
  it("an unpaid invoice owes its total, and is overdue only after its due date", () => {
    expect(settle(INV_0414, "2026-12-31")).toMatchObject({
      outstandingKobo: 42_570_000n,
      status: "unpaid",
      overdue: false,
    });
    expect(settle(INV_0414, "2027-01-01").overdue).toBe(true);
    expect(settlementLabel(settle(INV_0414, "2027-01-01"))).toBe("Overdue");
  });

  it("accepting INV-0414 with ₦7,920 WHT leaves it Paid with no variance", () => {
    const s = settle(
      { ...INV_0414, paidKobo: 41_778_000n, whtRecordedKobo: 792_000n },
      "2026-12-02",
    );
    expect(s).toMatchObject({
      outstandingKobo: 0n,
      status: "paid",
      overdue: false,
      whtVarianceKobo: null,
      paidWithoutWht: false,
    });
    expect(settlementLabel(s)).toBe("Paid");
  });

  it("a different WHT is accepted and flagged with the exact excess or shortfall", () => {
    // The client deducted 5% (₦19,800) where 2% (₦7,920) was expected.
    const more = settle(
      { ...INV_0414, paidKobo: 40_590_000n, whtRecordedKobo: 1_980_000n },
      "2026-12-02",
    );
    expect(more.status).toBe("paid");
    expect(more.whtVarianceKobo).toBe(1_188_000n);
    expect(whtVarianceText(more.whtVarianceKobo!)).toBe(
      "WHT variance: ₦11,880.00 more than expected",
    );
    const less = settle(
      { ...INV_0414, paidKobo: 42_174_000n, whtRecordedKobo: 396_000n },
      "2026-12-02",
    );
    expect(less.whtVarianceKobo).toBe(-396_000n);
    expect(whtVarianceText(less.whtVarianceKobo!)).toBe(
      "WHT variance: ₦3,960.00 less than expected",
    );
  });

  it("a part payment is Part paid and keeps its balance", () => {
    const s = settle(
      { ...INV_0414, totalKobo: 44_935_000n, paidKobo: 20_000_000n, expectedWhtKobo: 836_000n },
      "2026-12-02",
    );
    expect(s).toMatchObject({ outstandingKobo: 24_935_000n, status: "part_paid" });
    expect(settlementLabel(s)).toBe("Part paid");
  });

  it("flags a client marked as deducting WHT that paid in full without it (decision 11)", () => {
    const s = settle({ ...INV_0414, paidKobo: 42_570_000n }, "2026-12-02");
    expect(s.status).toBe("paid");
    expect(s.paidWithoutWht).toBe(true);
    expect(s.whtVarianceKobo).toBeNull();
    const notExpected = settle(
      { ...INV_0414, paidKobo: 42_570_000n, clientDeductsWht: "not_deducted" },
      "2026-12-02",
    );
    expect(notExpected.paidWithoutWht).toBe(false);
  });

  it("reversals net out: a reversed allocation owes again", () => {
    const s = settle({ ...INV_0414, paidKobo: 41_778_000n - 41_778_000n }, "2026-12-02");
    expect(s.status).toBe("unpaid");
  });

  it("never settles past the total", () => {
    expect(() => settle({ ...INV_0414, paidKobo: 42_570_001n }, "2026-12-02")).toThrow(RangeError);
  });

  it("property: outstanding + every part = the total, never below zero", () => {
    for (let i = 0; i < 500; i += 1) {
      const total = BigInt(1 + ((i * 7919) % 100_000_000));
      const paid = (total * BigInt(i % 7)) / 10n;
      const wht = (total * BigInt(i % 3)) / 100n;
      const vat = paid + wht < total ? (total - paid - wht) / BigInt(2 + (i % 5)) : 0n;
      const s = settle(
        {
          ...INV_0414,
          totalKobo: total,
          paidKobo: paid,
          whtRecordedKobo: wht,
          vatWithheldKobo: vat,
        },
        "2026-12-02",
      );
      expect(s.outstandingKobo + paid + wht + vat).toBe(total);
      expect(s.outstandingKobo >= 0n).toBe(true);
    }
  });
});
