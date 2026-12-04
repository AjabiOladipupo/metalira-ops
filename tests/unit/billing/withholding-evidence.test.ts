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

describe("VAT collected on a part payment (answer 3)", () => {
  const i412 = inv("INV-0412");

  it("is cash x invoice VAT / gross total, rounded half away from zero per payment", () => {
    const args = {
      invoiceVatKobo: kobo(i412.vat),
      invoiceTotalKobo: kobo(i412.total),
      clientWithholdsVat: false,
    };
    // 61,243,750 x 4,481,250 / 64,231,250 = 4,272,819.77 kobo.
    expect(vatCollected({ ...args, cashKobo: kobo(612437.5) })).toBe(4272820n);
    // A reversal takes back exactly what its payment counted.
    expect(vatCollected({ ...args, cashKobo: -kobo(612437.5) })).toBe(-4272820n);
    // Paid in full, cash equal to the total: all the VAT.
    expect(vatCollected({ ...args, cashKobo: kobo(i412.total) })).toBe(kobo(i412.vat));
    // Half a kobo rounds up: 1 kobo of cash on a 2-kobo invoice with 1 kobo of VAT.
    expect(
      vatCollected({
        cashKobo: 1n,
        invoiceVatKobo: 1n,
        invoiceTotalKobo: 2n,
        clientWithholdsVat: false,
      }),
    ).toBe(1n);
  });

  it("is 0 for a client that withholds VAT, and for an invoice with no VAT", () => {
    const i414 = inv("INV-0414");
    expect(
      vatCollected({
        cashKobo: kobo(396000),
        invoiceVatKobo: kobo(i414.vat),
        invoiceTotalKobo: kobo(i414.total),
        clientWithholdsVat: true,
      }),
    ).toBe(0n);
    expect(
      vatCollected({
        cashKobo: kobo(1000),
        invoiceVatKobo: 0n,
        invoiceTotalKobo: kobo(1000),
        clientWithholdsVat: false,
      }),
    ).toBe(0n);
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
