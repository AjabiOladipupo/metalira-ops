/**
 * FP.5 money review fixes (5 Dec 2026), the TypeScript twins of private.deposit_deduction_figures
 * and private.post_credit_note:
 * - M1: a credit of the rest of a deposit takes exactly the VAT and WHT no deduction took, so a
 *   deposit's VAT across its deduction and its credit adds up to the invoice's VAT to the kobo;
 *   a part is capped at what is left.
 * - M2: a deduction takes only what the client has paid of the deposit (Claude default under the
 *   owner's delegation, 5 Dec 2026, review M2).
 * - M3: a final invoice a 100% deposit brings to nothing still reverses, with a note of nothing.
 * - L6: no "(VAT ₦0.00 already invoiced)" when a deduction's VAT share is nothing.
 */
import { describe, expect, it } from "vitest";

import {
  CreditNoteError,
  composeCreditNote,
  type CreditableInvoice,
  type CreditableLine,
} from "@/lib/billing/credit-notes";
import {
  DepositError,
  deductionFigures,
  deductionRefusal,
  unpaidMessage,
  type DepositFacts,
} from "@/lib/billing/deposits";
import { finalInvoiceRows, type InvoiceDocumentLine } from "@/lib/billing/invoice-document";

/** A ₦10,000 deposit at VAT 7.5% (₦750.00) and WHT 5% (₦500.00), all paid. */
const DEPOSIT: DepositFacts = {
  invoiceId: "dep",
  number: "INV-0500",
  contractId: "contract",
  issueDate: "2026-12-01",
  service: "Consultancy",
  amountKobo: 1_000_000n,
  whtRateBps: 500,
  whtKobo: 50_000n,
  vatKobo: 75_000n,
  serviceType: "services",
  vatTreatment: "standard",
  vatRateBps: 750,
  availableKobo: 1_000_000n,
  vatLeftKobo: 75_000n,
  whtLeftKobo: 50_000n,
  clientDeductsWht: "expected",
  clientWithholdsVat: false,
  paidKobo: 1_000_000n,
  deductibleKobo: 1_000_000n,
};

const depositLine: CreditableLine = {
  id: "deposit-line",
  position: 1,
  kind: "deposit",
  description: "Deposit: consultancy",
  amountKobo: 1_000_000n,
  expectedWhtKobo: 50_000n,
  whtRateBps: 500,
  vatable: true,
  creditedKobo: 0n,
  creditedWhtKobo: 0n,
};

/** The deposit invoice after a final invoice deducted `deducted`, as credit-notes-data reads it. */
function depositInvoice(
  deducted: { amountKobo: bigint; vatKobo: bigint; whtKobo: bigint },
  extra: Partial<CreditableInvoice> = {},
): CreditableInvoice {
  return {
    vatTreatment: "standard",
    vatRateBps: 750,
    vatKobo: 75_000n,
    expectedWhtKobo: 50_000n,
    clientDeductsWht: "expected",
    clientWithholdsVat: false,
    creditedVatKobo: 0n,
    creditedWhtKobo: 0n,
    lines: [depositLine],
    depositAvailableKobo: 1_000_000n - deducted.amountKobo,
    depositVatLeftKobo: 75_000n + deducted.vatKobo,
    depositWhtLeftKobo: 50_000n + deducted.whtKobo,
    ...extra,
  };
}

describe("money review M1: a credit on a deposit line takes what the deductions left", () => {
  it("adds the deposit's VAT up to exactly ₦750.00 across a ₦5,000.20 deduction and a ₦4,999.80 credit", () => {
    const deduction = deductionFigures(DEPOSIT, 500_020n);
    // ₦5,000.20 × 7.5% = ₦375.015, half up ₦375.02.
    expect(deduction.vatKobo).toBe(-37_502n);
    expect(deduction.whtKobo).toBe(-25_001n);

    const note = composeCreditNote(depositInvoice({ amountKobo: 500_020n, ...deduction }), [
      { lineId: "deposit-line", amountKobo: 499_980n, billAgain: false },
    ]);
    expect(note.subtotalKobo).toBe(-499_980n);
    // At the rate it would be ₦374.985, half up ₦374.99, and ₦750.01 in all; the rest is ₦374.98.
    expect(note.vatKobo).toBe(-37_498n);
    expect(-deduction.vatKobo - note.vatKobo).toBe(75_000n);
    expect(note.totalKobo).toBe(-499_980n - 37_498n);
    expect(note.expectedWhtKobo).toBe(-24_999n);
    expect(-deduction.whtKobo - note.expectedWhtKobo).toBe(50_000n);
  });

  it("caps a part credit's VAT and WHT at what is left of the deposit", () => {
    // Deductions took all but ₦10.00 of the deposit, and all but 70 kobo of its VAT.
    const inv = depositInvoice({ amountKobo: 999_000n, vatKobo: -74_930n, whtKobo: -49_990n });
    const note = composeCreditNote(inv, [
      { lineId: "deposit-line", amountKobo: 999n, billAgain: false },
    ]);
    // At the rate: ₦9.99 × 7.5% = 75 kobo, more than the 70 left; WHT 50 kobo, more than 10.
    expect(note.vatKobo).toBe(-70n);
    expect(note.expectedWhtKobo).toBe(-10n);
  });

  it("refuses a credit of more than the deductions left", () => {
    expect(() =>
      composeCreditNote(
        depositInvoice({ amountKobo: 500_020n, vatKobo: -37_502n, whtKobo: -25_001n }),
        [{ lineId: "deposit-line", amountKobo: 499_981n, billAgain: false }],
      ),
    ).toThrow(CreditNoteError);
  });
});

describe("money review M2: a deduction takes only what the client has paid", () => {
  const halfPaid: DepositFacts = { ...DEPOSIT, paidKobo: 400_000n, deductibleKobo: 400_000n };
  const invoice = {
    contractId: "contract",
    vatTreatment: "standard" as const,
    vatRateBps: 750,
    clientDeductsWht: "expected" as const,
    clientWithholdsVat: false,
  };

  it("deducts up to the paid part and refuses beyond it", () => {
    expect(deductionFigures(halfPaid, 400_000n).vatKobo).toBe(-30_000n);
    expect(() => deductionFigures(halfPaid, 400_001n)).toThrow(DepositError);
    expect(() => deductionFigures(halfPaid, 400_001n)).toThrow(unpaidMessage("INV-0500"));
  });

  it("refuses the rest of an unpaid deposit, even though it is all available", () => {
    const unpaid: DepositFacts = { ...DEPOSIT, paidKobo: 0n, deductibleKobo: 0n };
    expect(() => deductionFigures(unpaid, 1_000_000n)).toThrow(unpaidMessage("INV-0500"));
    expect(deductionRefusal(unpaid, invoice)).toBe(unpaidMessage("INV-0500"));
    expect(deductionRefusal(halfPaid, invoice)).toBeNull();
    expect(deductionRefusal(DEPOSIT, invoice)).toBeNull();
  });

  it("refuses a final invoice with other client tax settings (review L3)", () => {
    expect(deductionRefusal(DEPOSIT, { ...invoice, clientWithholdsVat: true })).toMatch(
      /client tax settings/,
    );
    expect(deductionRefusal(DEPOSIT, { ...invoice, clientDeductsWht: "not_deducted" })).toMatch(
      /client tax settings/,
    );
  });
});

describe("money review M3: a final invoice a 100% deposit brings to nothing reverses", () => {
  const work: CreditableLine = {
    id: "work",
    position: 1,
    kind: "job",
    description: "Consultancy, December",
    amountKobo: 1_000_000n,
    expectedWhtKobo: 50_000n,
    whtRateBps: 500,
    vatable: true,
    creditedKobo: 0n,
    creditedWhtKobo: 0n,
  };
  const deduction: CreditableLine = {
    id: "deduction",
    position: 2,
    kind: "deposit_deduction",
    description: "Less: deposit, INV-0500",
    amountKobo: -1_000_000n,
    expectedWhtKobo: -50_000n,
    whtRateBps: 500,
    vatable: true,
    creditedKobo: 0n,
    creditedWhtKobo: 0n,
  };
  const finalInvoice: CreditableInvoice = {
    vatTreatment: "standard",
    vatRateBps: 750,
    vatKobo: 0n,
    expectedWhtKobo: 0n,
    clientDeductsWht: "expected",
    clientWithholdsVat: false,
    creditedVatKobo: 0n,
    creditedWhtKobo: 0n,
    lines: [work, deduction],
  };

  it("composes a clearing note of nothing that gives the deduction back", () => {
    const note = composeCreditNote(finalInvoice, [
      { lineId: "work", billAgain: false },
      { lineId: "deduction", billAgain: false },
    ]);
    expect(note.clearsInvoice).toBe(true);
    expect(note.subtotalKobo).toBe(0n);
    expect(note.vatKobo).toBe(0n);
    expect(note.totalKobo).toBe(0n);
    expect(note.expectedWhtKobo).toBe(0n);
    expect(note.lines.map((l) => l.amountKobo)).toEqual([-1_000_000n, 1_000_000n]);
  });

  it("still refuses the work alone, which would leave the deduction standing", () => {
    expect(() => composeCreditNote(finalInvoice, [{ lineId: "work", billAgain: false }])).toThrow(
      CreditNoteError,
    );
  });
});

describe("review L6: a deduction's printed VAT share", () => {
  const line = (amountKobo: bigint, deductionVatKobo?: bigint): InvoiceDocumentLine => ({
    description: amountKobo < 0n ? "Less: deposit, INV-0500" : "Consultancy",
    sourceSummary: "",
    kind: amountKobo < 0n ? "deposit_deduction" : "job",
    unit: amountKobo < 0n ? "deposit_deduction" : "job",
    quantity: "1",
    unitRateKobo: amountKobo,
    amountKobo,
    vatable: true,
    disbursement: false,
    manualReason: null,
    ...(deductionVatKobo !== undefined ? { deductionVatKobo } : {}),
  });

  it("prints the share when there is one and leaves it out when it is nothing", () => {
    const withVat = finalInvoiceRows([line(2_000_000n), line(-1_000_000n, -75_000n)], true);
    expect(withVat[1]?.label).toMatch(/\(VAT .+ already invoiced\)$/);
    const noVat = finalInvoiceRows([line(2_000_000n), line(-1_000_000n, 0n)], true);
    expect(noVat[1]?.label).toBe("Less: deposit, INV-0500");
  });
});
