/**
 * Slice AC.1: the accountant's answers of 4 Dec 2026 on withholding evidence, to the kobo.
 * - Answer 2: one WHT credit note over an invoice paid in parts, shared in proportion to what each
 *   payment settled (cash + WHT + VAT withheld) of the invoice; the unpaid rest's share waits;
 *   rounding by largest remainder so shares sum to the note exactly.
 * - Answer 3: VAT collected per payment = cash x invoice VAT / gross total, rounded half away from
 *   zero per payment; 0 for a VAT-withholding client.
 * - Answers 1 and 10: the credit-note line and the invoice's request for proof of VAT withheld.
 * Fixtures: the October 2026 golden invoices (fixtures/october-2026-golden.json).
 */
import { describe, expect, it } from "vitest";

import golden from "../../../fixtures/october-2026-golden.json";
import {
  evidenceFigures,
  namedPaymentShares,
  vatCollected,
  vatProofRequest,
  vatWithheldCreditLine,
  wholeInvoiceWhtBound,
  wholeInvoiceWhtShares,
} from "@/lib/billing/withholding-evidence";
import { formatNaira, parseNairaToKobo, type Kobo } from "@/lib/money";

const kobo = (naira: number): Kobo => parseNairaToKobo(String(naira));
const inv = (n: string) => golden.invoices.find((i) => i.number === n)!;

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";

describe("one WHT credit note over an invoice paid in parts (answer 2)", () => {
  // INV-0412: ₦642,312.50 gross, expected WHT ₦11,950.00 (2% of ₦597,500).
  const total = kobo(inv("INV-0412").total);

  it("shares the note by each payment's settled amount, the unpaid rest waiting", () => {
    // Two part payments: ₦300,000 settled (cash 294,000 + WHT 6,000) and ₦200,000 settled.
    const r = wholeInvoiceWhtShares({
      noteLeftKobo: kobo(11950),
      basisKobo: total,
      settledAllKobo: kobo(500000),
      newPayments: [
        { allocationId: B, settledKobo: kobo(200000) },
        { allocationId: A, settledKobo: kobo(300000) },
      ],
    });
    // 11,950 x 300,000 / 642,312.50 = 5,581.39...; x 200,000 / ... = 3,720.93...; rest 2,647.67...
    expect(r.shares).toEqual([
      { allocationId: A, shareKobo: 558140n },
      { allocationId: B, shareKobo: 372093n },
    ]);
    expect(r.awaitingPaymentKobo).toBe(264767n);
    expect(r.shares.reduce((s, x) => s + x.shareKobo, 0n) + r.awaitingPaymentKobo).toBe(
      kobo(11950),
    );
  });

  it("gives the whole note to the payments once the invoice is paid in full", () => {
    const r = wholeInvoiceWhtShares({
      noteLeftKobo: kobo(11950),
      basisKobo: total,
      settledAllKobo: total,
      newPayments: [
        { allocationId: A, settledKobo: kobo(321156.25) },
        { allocationId: B, settledKobo: kobo(321156.25) },
      ],
    });
    expect(r.awaitingPaymentKobo).toBe(0n);
    expect(r.shares.map((x) => x.shareKobo)).toEqual([597500n, 597500n]);
  });

  it("rounds by largest remainder, ties to the earlier payment, and always sums exactly", () => {
    // Three equal thirds of a 100 kobo note: 34, 33, 33.
    const r = wholeInvoiceWhtShares({
      noteLeftKobo: 100n,
      basisKobo: 3n,
      settledAllKobo: 3n,
      newPayments: [
        { allocationId: C, settledKobo: 1n },
        { allocationId: A, settledKobo: 1n },
        { allocationId: B, settledKobo: 1n },
      ],
    });
    expect(r.shares.map((x) => [x.allocationId, x.shareKobo])).toEqual([
      [A, 34n],
      [B, 33n],
      [C, 33n],
    ]);
    for (let note = 1n; note < 2000n; note += 37n) {
      const s = wholeInvoiceWhtShares({
        noteLeftKobo: note,
        basisKobo: 1000003n,
        settledAllKobo: 700001n,
        newPayments: [
          { allocationId: A, settledKobo: 333333n },
          { allocationId: B, settledKobo: 366668n },
        ],
      });
      expect(s.shares.reduce((t, x) => t + x.shareKobo, 0n) + s.awaitingPaymentKobo).toBe(note);
    }
  });

  it("spreads the rest left on a note over payments made since", () => {
    // First payment got 558,140 of 1,195,000; a later payment of ₦342,312.50 settles the invoice.
    const r = wholeInvoiceWhtShares({
      noteLeftKobo: kobo(11950) - 558140n,
      basisKobo: total,
      settledAllKobo: total,
      newPayments: [{ allocationId: B, settledKobo: kobo(342312.5) }],
    });
    expect(r.shares).toEqual([{ allocationId: B, shareKobo: kobo(11950) - 558140n }]);
    expect(r.awaitingPaymentKobo).toBe(0n);
  });

  it("bounds the note by the larger of the expected and the recorded WHT", () => {
    expect(wholeInvoiceWhtBound(kobo(11950), kobo(6000))).toBe(kobo(11950));
    expect(wholeInvoiceWhtBound(kobo(11950), kobo(12500))).toBe(kobo(12500));
    expect(wholeInvoiceWhtBound(0n, -1n)).toBe(0n);
  });
});

describe("a note or proof over named payments", () => {
  it("equals what was recorded on each when the amount equals their sum", () => {
    expect(
      namedPaymentShares(kobo(9000), [
        { allocationId: B, recordedKobo: kobo(3000) },
        { allocationId: A, recordedKobo: kobo(6000) },
      ]),
    ).toEqual([
      { allocationId: A, shareKobo: kobo(6000) },
      { allocationId: B, shareKobo: kobo(3000) },
    ]);
  });

  it("shares a smaller note in proportion, summing exactly", () => {
    const s = namedPaymentShares(1000n, [
      { allocationId: A, recordedKobo: 1n },
      { allocationId: B, recordedKobo: 2n },
    ]);
    expect(s.map((x) => x.shareKobo)).toEqual([333n, 667n]);
  });
});

describe("VAT collected on a part payment (answer 3, money review M3)", () => {
  const i412 = inv("INV-0412");
  const inv412 = { invoiceVatKobo: kobo(i412.vat), invoiceTotalKobo: kobo(i412.total) };

  it("is the VAT in what the payment settled, rounded half away from zero per payment", () => {
    // Cash ₦600,487.50 + WHT ₦11,950 settles ₦612,437.50: 61,243,750 x 4,481,250 / 64,231,250
    // = 4,272,819.77 kobo of VAT, ₦42,728.20.
    const paid = { ...inv412, cashKobo: kobo(600487.5), whtKobo: kobo(11950), vatWithheldKobo: 0n };
    expect(vatCollected(paid)).toBe(4272820n);
    // A reversal takes back exactly what its payment counted.
    expect(vatCollected({ ...paid, cashKobo: -paid.cashKobo, whtKobo: -paid.whtKobo })).toBe(
      -4272820n,
    );
    // Paid in full: all the VAT.
    expect(
      vatCollected({ ...inv412, cashKobo: kobo(i412.total), whtKobo: 0n, vatWithheldKobo: 0n }),
    ).toBe(kobo(i412.vat));
    // Half a kobo rounds up.
    expect(
      vatCollected({
        cashKobo: 1n,
        whtKobo: 0n,
        vatWithheldKobo: 0n,
        invoiceVatKobo: 1n,
        invoiceTotalKobo: 2n,
      }),
    ).toBe(1n);
  });

  it("takes off the VAT withheld on that payment, never below 0", () => {
    const i414 = inv("INV-0414");
    const args = { invoiceVatKobo: kobo(i414.vat), invoiceTotalKobo: kobo(i414.total) };
    // A withholding client that withheld all the VAT: nothing collected.
    expect(
      vatCollected({
        ...args,
        cashKobo: kobo(i414.total) - kobo(7920) - kobo(i414.vat),
        whtKobo: kobo(7920),
        vatWithheldKobo: kobo(i414.vat),
      }),
    ).toBe(0n);
    // The same client paying gross this time: the VAT is collected.
    expect(
      vatCollected({ ...args, cashKobo: kobo(i414.total), whtKobo: 0n, vatWithheldKobo: 0n }),
    ).toBe(kobo(i414.vat));
    // Withheld part of the VAT: the rest is collected.
    expect(
      vatCollected({
        ...args,
        cashKobo: kobo(i414.total) - kobo(10000),
        whtKobo: 0n,
        vatWithheldKobo: kobo(10000),
      }),
    ).toBe(kobo(i414.vat) - kobo(10000));
    // Withheld more than the VAT in a part payment: 0, never negative.
    expect(
      vatCollected({ ...args, cashKobo: kobo(1000), whtKobo: 0n, vatWithheldKobo: kobo(5000) }),
    ).toBe(0n);
    // No VAT on the invoice.
    expect(
      vatCollected({
        cashKobo: kobo(1000),
        whtKobo: 0n,
        vatWithheldKobo: 0n,
        invoiceVatKobo: 0n,
        invoiceTotalKobo: kobo(1000),
      }),
    ).toBe(0n);
  });
});

describe("what a note or proof covers on the tracker (money review M2)", () => {
  it("counts the share received and the rest awaited, short until the share reaches it", () => {
    expect(evidenceFigures({ recordedKobo: 600000n, shareKobo: null })).toEqual({
      state: "awaited",
      receivedKobo: 0n,
      awaitedKobo: 600000n,
    });
    expect(
      evidenceFigures({ recordedKobo: 600000n, shareKobo: null, waitingOnNote: true }),
    ).toEqual({ state: "waiting_on_note", receivedKobo: 0n, awaitedKobo: 600000n });
    // A partial note.
    expect(evidenceFigures({ recordedKobo: 600000n, shareKobo: 558140n })).toEqual({
      state: "short",
      receivedKobo: 558140n,
      awaitedKobo: 41860n,
    });
    // A ₦0 share is short by everything recorded.
    expect(evidenceFigures({ recordedKobo: 600000n, shareKobo: 0n })).toEqual({
      state: "short",
      receivedKobo: 0n,
      awaitedKobo: 600000n,
    });
    // At or over what was recorded: received, nothing awaited.
    expect(evidenceFigures({ recordedKobo: 600000n, shareKobo: 600000n }).state).toBe("received");
    expect(evidenceFigures({ recordedKobo: 0n, shareKobo: 372093n })).toEqual({
      state: "received",
      receivedKobo: 372093n,
      awaitedKobo: 0n,
    });
  });
});

describe("the words (answers 1 and 10)", () => {
  it("asks a VAT-withholding client for its proof, naming the invoice and the amount", () => {
    expect(vatProofRequest("INV-0414", kobo(29700), (k) => formatNaira(k))).toBe(
      "Please send a VAT withholding schedule or remittance receipt (or the TaxPro-Max VAT credit note) showing our TIN, INV-0414 and the VAT amount of ₦29,700.00.",
    );
  });

  it("tells a VAT-withholding client to adjust its next VAT schedule on a credit note", () => {
    expect(vatWithheldCreditLine({ clientWithholdsVat: true, vatKobo: -75000n })).toContain(
      "next VAT withholding schedule against this credit note",
    );
    expect(vatWithheldCreditLine({ clientWithholdsVat: false, vatKobo: -75000n })).toBeNull();
    expect(vatWithheldCreditLine({ clientWithholdsVat: true, vatKobo: 0n })).toBeNull();
  });
});
