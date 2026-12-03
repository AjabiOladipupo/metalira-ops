/**
 * Slice 6.7: credit notes (src/lib/billing/credit-notes.ts), the twin of private.post_credit_note.
 * - A full credit note mirrors the invoice to the kobo (half away from zero), whatever the order
 *   of partial credits before it; VAT is reversed at the invoice's rate, once per credit note,
 *   capped at what is left.
 * - Expected WHT is worked out again (before payment), and nothing is reversed for a client that
 *   doesn't deduct it.
 * - "Bill again" only on a line with work, credited in full.
 * - After payment (the accountant): the WHT the client deducted on the credited lines is kept and
 *   only the net cash plus the VAT adjustment goes to the client's credit.
 */
import { describe, expect, it } from "vitest";

import {
  CreditNoteError,
  allocationExpectedWht,
  composeCreditNote,
  creditRelease,
  whtNoteLabel,
  type CreditableInvoice,
  type CreditableLine,
} from "@/lib/billing/credit-notes";
import { settle } from "@/lib/billing/settlement";

const line = (
  id: string,
  position: number,
  amountKobo: bigint,
  whtRateBps = 200,
  kind: CreditableLine["kind"] = "work",
): CreditableLine => ({
  id,
  position,
  kind,
  description: `Line ${position}`,
  amountKobo,
  expectedWhtKobo: (amountKobo * BigInt(whtRateBps) + 5_000n) / 10_000n,
  whtRateBps,
  vatable: true,
  creditedKobo: 0n,
  creditedWhtKobo: 0n,
});

/** INV-0412 (golden): ₦275,000 + ₦300,000 + ₦22,500 at 2% WHT, VAT 7.5% = ₦44,812.50. */
const INV_0412: CreditableInvoice = {
  vatTreatment: "standard",
  vatRateBps: 750,
  vatKobo: 4_481_250n,
  expectedWhtKobo: 1_195_000n,
  clientDeductsWht: "expected",
  clientWithholdsVat: false,
  creditedVatKobo: 0n,
  creditedWhtKobo: 0n,
  lines: [
    line("day", 1, 27_500_000n),
    line("night", 2, 30_000_000n),
    line("ot", 3, 2_250_000n, 200, "overtime"),
  ],
};

/** Applies a credit note to the invoice, as the database's sums do. */
function after(inv: CreditableInvoice, note: ReturnType<typeof composeCreditNote>) {
  return {
    ...inv,
    creditedVatKobo: inv.creditedVatKobo - note.vatKobo,
    creditedWhtKobo: inv.creditedWhtKobo - note.expectedWhtKobo,
    lines: inv.lines.map((l) => {
      const c = note.lines.find((x) => x.lineId === l.id);
      return c
        ? {
            ...l,
            creditedKobo: l.creditedKobo - c.amountKobo,
            creditedWhtKobo: l.creditedWhtKobo - c.whtKobo,
          }
        : l;
    }),
  };
}

describe("composeCreditNote", () => {
  it("crediting INV-0412's day line takes off the line and its VAT", () => {
    const n = composeCreditNote(INV_0412, [{ lineId: "day", billAgain: true }]);
    expect(n.subtotalKobo).toBe(-27_500_000n);
    expect(n.vatKobo).toBe(-2_062_500n);
    expect(n.totalKobo).toBe(-29_562_500n);
    expect(n.expectedWhtKobo).toBe(-550_000n);
    expect(n.lines[0]).toMatchObject({ billAgain: true, clearsLine: true });
    expect(n.clearsInvoice).toBe(false);
  });

  it("a full credit note is exactly minus the invoice", () => {
    const n = composeCreditNote(INV_0412, [
      { lineId: "ot", billAgain: false },
      { lineId: "day", billAgain: false },
      { lineId: "night", billAgain: false },
    ]);
    expect(n.lines.map((l) => l.position)).toEqual([1, 2, 3]);
    expect(n.subtotalKobo).toBe(-59_750_000n);
    expect(n.vatKobo).toBe(-4_481_250n);
    expect(n.totalKobo).toBe(-64_231_250n);
    expect(n.expectedWhtKobo).toBe(-1_195_000n);
    expect(n.clearsInvoice).toBe(true);
  });

  it("partial credits always sum to minus the invoice once the last one clears it", () => {
    // Odd amounts so each partial VAT rounds; the clearing note takes exactly what is left.
    for (const split of [1n, 333n, 12_345n, 1_000_001n]) {
      let inv: CreditableInvoice = INV_0412;
      const notes: ReturnType<typeof composeCreditNote>[] = [];
      const first = composeCreditNote(inv, [
        { lineId: "day", amountKobo: split, billAgain: false },
        { lineId: "ot", amountKobo: 777n, billAgain: false },
      ]);
      notes.push(first);
      inv = after(inv, first);
      const second = composeCreditNote(inv, [{ lineId: "night", billAgain: false }]);
      notes.push(second);
      inv = after(inv, second);
      const last = composeCreditNote(inv, [
        { lineId: "day", billAgain: false },
        { lineId: "ot", billAgain: false },
      ]);
      notes.push(last);
      expect(last.clearsInvoice).toBe(true);
      const sum = (f: (n: (typeof notes)[number]) => bigint) =>
        notes.reduce((s, n) => s + f(n), 0n);
      expect(sum((n) => n.subtotalKobo)).toBe(-59_750_000n);
      expect(sum((n) => n.vatKobo)).toBe(-4_481_250n);
      expect(sum((n) => n.totalKobo)).toBe(-64_231_250n);
      expect(sum((n) => n.expectedWhtKobo)).toBe(-1_195_000n);
    }
  });

  it("rounds VAT and WHT half away from zero on a part of a line", () => {
    // ₦0.10 at 7.5% is 0.75 kobo: rounds to 1 kobo away from zero; WHT 2% of 10 kobo is 0.2: 0.
    const n = composeCreditNote(INV_0412, [{ lineId: "day", amountKobo: 10n, billAgain: false }]);
    expect(n.vatKobo).toBe(-1n);
    expect(n.lines[0]!.whtKobo).toBe(0n);
    const m = composeCreditNote(INV_0412, [{ lineId: "day", amountKobo: 25n, billAgain: false }]);
    expect(m.lines[0]!.whtKobo).toBe(-1n); // 0.5 kobo, half away from zero
  });

  it("reverses no expected WHT for a client that doesn't deduct it", () => {
    const n = composeCreditNote(
      { ...INV_0412, clientDeductsWht: "not_deducted", expectedWhtKobo: 0n },
      [{ lineId: "day", billAgain: false }],
    );
    expect(n.expectedWhtKobo).toBe(0n);
    expect(n.totalKobo).toBe(-29_562_500n);
  });

  it("reverses the VAT withheld with the VAT for a client that withholds it", () => {
    const n = composeCreditNote({ ...INV_0412, clientWithholdsVat: true }, [
      { lineId: "day", billAgain: false },
    ]);
    expect(n.expectedVatWithheldKobo).toBe(-2_062_500n);
  });

  it("charges no VAT back on an invoice without a VAT line", () => {
    const n = composeCreditNote(
      { ...INV_0412, vatTreatment: "not_registered", vatRateBps: 0, vatKobo: 0n },
      [{ lineId: "day", billAgain: false }],
    );
    expect(n.vatKobo).toBe(0n);
    expect(n.totalKobo).toBe(-27_500_000n);
  });

  it("refuses more than is left, a line twice, another invoice's line and bill again on a part", () => {
    expect(() =>
      composeCreditNote(INV_0412, [{ lineId: "day", amountKobo: 27_500_001n, billAgain: false }]),
    ).toThrow(CreditNoteError);
    expect(() =>
      composeCreditNote(INV_0412, [
        { lineId: "day", billAgain: false },
        { lineId: "day", billAgain: false },
      ]),
    ).toThrow("Choose each line once.");
    expect(() => composeCreditNote(INV_0412, [{ lineId: "x", billAgain: false }])).toThrow(
      "A line isn't on this invoice.",
    );
    expect(() =>
      composeCreditNote(INV_0412, [{ lineId: "day", amountKobo: 100n, billAgain: true }]),
    ).toThrow("credited in full");
    const manual = { ...INV_0412, lines: [line("m", 1, 1_000_000n, 0, "manual")] };
    expect(() => composeCreditNote(manual, [{ lineId: "m", billAgain: true }])).toThrow(
      "credited in full",
    );
    expect(() => composeCreditNote(INV_0412, [])).toThrow(CreditNoteError);
  });
});

describe("creditRelease (the accountant: before and after payment)", () => {
  it("before payment nothing is released: the invoice just owes less", () => {
    expect(
      creditRelease({
        creditKobo: 29_562_500n,
        outstandingKobo: 64_231_250n,
        whtLeftExpectedKobo: 645_000n,
        vatLeftExpectedKobo: 0n,
        whtRecordedKobo: 0n,
        whtKeptSoFarKobo: 0n,
        vatWithheldKobo: 0n,
        vatKeptSoFarKobo: 0n,
      }),
    ).toEqual({ releasedKobo: 0n, whtKeptKobo: 0n, vatKeptKobo: 0n, toCreditKobo: 0n });
  });

  it("after Greenfield paid ₦417,780 with ₦7,920 WHT, crediting ₦100,000 keeps ₦2,000 WHT and credits ₦105,500", () => {
    const r = creditRelease({
      creditKobo: 10_750_000n,
      outstandingKobo: 0n,
      whtLeftExpectedKobo: 592_000n,
      vatLeftExpectedKobo: 0n,
      whtRecordedKobo: 792_000n,
      whtKeptSoFarKobo: 0n,
      vatWithheldKobo: 0n,
      vatKeptSoFarKobo: 0n,
    });
    expect(r).toEqual({
      releasedKobo: 10_750_000n,
      whtKeptKobo: 200_000n,
      vatKeptKobo: 0n,
      toCreditKobo: 10_550_000n,
    });
    // The invoice stays settled, with no WHT variance: the kept WHT is part of what is expected.
    const s = settle(
      {
        totalKobo: 42_570_000n,
        paidKobo: 41_778_000n,
        whtRecordedKobo: 792_000n,
        vatWithheldKobo: 0n,
        creditedKobo: 10_750_000n,
        releasedKobo: r.releasedKobo,
        expectedWhtKobo: 792_000n - 200_000n + r.whtKeptKobo,
        clientDeductsWht: "expected",
        dueDate: "2026-12-31",
      },
      "2026-12-02",
    );
    expect(s).toMatchObject({ outstandingKobo: 0n, status: "paid", whtVarianceKobo: null });
  });

  it("a full credit after payment credits the net cash and is Credited", () => {
    const r = creditRelease({
      creditKobo: 42_570_000n,
      outstandingKobo: 0n,
      whtLeftExpectedKobo: 0n,
      vatLeftExpectedKobo: 0n,
      whtRecordedKobo: 792_000n,
      whtKeptSoFarKobo: 0n,
      vatWithheldKobo: 0n,
      vatKeptSoFarKobo: 0n,
    });
    expect(r.toCreditKobo).toBe(41_778_000n);
    expect(r.whtKeptKobo).toBe(792_000n);
    const s = settle(
      {
        totalKobo: 42_570_000n,
        paidKobo: 41_778_000n,
        whtRecordedKobo: 792_000n,
        vatWithheldKobo: 0n,
        creditedKobo: 42_570_000n,
        releasedKobo: r.releasedKobo,
        expectedWhtKobo: 792_000n,
        clientDeductsWht: "expected",
        dueDate: "2026-12-31",
      },
      "2026-12-02",
    );
    expect(s).toMatchObject({ outstandingKobo: 0n, status: "credited" });
  });

  it("a part payment: only the part beyond what is owed is released, and VAT withheld is kept", () => {
    const r = creditRelease({
      creditKobo: 30_000_000n,
      outstandingKobo: 24_935_000n,
      whtLeftExpectedKobo: 0n,
      vatLeftExpectedKobo: 0n,
      whtRecordedKobo: 0n,
      whtKeptSoFarKobo: 0n,
      vatWithheldKobo: 1_000_000n,
      vatKeptSoFarKobo: 0n,
    });
    expect(r).toEqual({
      releasedKobo: 5_065_000n,
      whtKeptKobo: 0n,
      vatKeptKobo: 1_000_000n,
      toCreditKobo: 4_065_000n,
    });
  });
});

describe("creditRelease: WHT over, under and not expected (money review H1)", () => {
  // Invoice ₦107,500 (₦100,000 + ₦7,500 VAT), expected WHT ₦2,000.
  const base = {
    outstandingKobo: 0n,
    whtKeptSoFarKobo: 0n,
    vatWithheldKobo: 0n,
    vatKeptSoFarKobo: 0n,
    vatLeftExpectedKobo: 0n,
  };

  it("over-deducted (₦3,000 WHT): a full credit keeps all of it and credits only the cash", () => {
    const r = creditRelease({
      ...base,
      creditKobo: 10_750_000n,
      whtRecordedKobo: 300_000n,
      whtLeftExpectedKobo: 0n,
    });
    expect(r).toMatchObject({ whtKeptKobo: 300_000n, toCreditKobo: 10_450_000n });
  });

  it("a client marked not to deduct that deducted ₦2,000 anyway gets only its cash back", () => {
    const r = creditRelease({
      ...base,
      creditKobo: 10_750_000n,
      whtRecordedKobo: 200_000n,
      whtLeftExpectedKobo: 0n,
    });
    expect(r).toMatchObject({ whtKeptKobo: 200_000n, toCreditKobo: 10_550_000n });
  });

  it("under-deducted (₦1,000 WHT): crediting half keeps none, as the half left expects ₦1,000", () => {
    const r = creditRelease({
      ...base,
      creditKobo: 5_375_000n,
      whtRecordedKobo: 100_000n,
      whtLeftExpectedKobo: 100_000n,
    });
    expect(r).toMatchObject({ whtKeptKobo: 0n, toCreditKobo: 5_375_000n });
  });
});

describe("the WHT tracker", () => {
  it("labels and a part payment's expected WHT", () => {
    expect(whtNoteLabel("awaited")).toBe("Awaiting WHT credit note");
    expect(whtNoteLabel("received")).toBe("WHT credit note received");
    // INV-0414: ₦425,700 total, ₦7,920 expected; a payment settling half of it expects ₦3,960.
    expect(
      allocationExpectedWht({
        settledKobo: 21_285_000n,
        invoiceTotalKobo: 42_570_000n,
        expectedWhtKobo: 792_000n,
      }),
    ).toBe(396_000n);
    expect(
      allocationExpectedWht({ settledKobo: 1n, invoiceTotalKobo: 3n, expectedWhtKobo: 0n }),
    ).toBeNull();
  });
});
