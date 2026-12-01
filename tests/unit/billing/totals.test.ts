/**
 * Slice 6.0: invoice and credit-note totals (docs/PHASE_6.md decisions 9, 10, 12 and 16; "Tests
 * that gate the engine"). VAT once per invoice and only for a standard treatment; WHT per line;
 * expected receipts; credit-note rounding half away from zero; and property loops: lines sum to
 * the subtotal, VAT rounds once, WHT per line sums to the expected WHT, a full credit note is
 * exactly minus the invoice, and VAT shares sum to the VAT.
 */
import { describe, expect, it } from "vitest";

import { applyBps, sumKobo } from "@/lib/money";
import { manualLine, priceWork, type PricedLine } from "@/lib/billing/pricing";
import {
  creditLine,
  creditNoteTotals,
  dueDate,
  invoiceTotals,
  lineWht,
  paymentTermsDays,
  vatShares,
  type ClientTax,
} from "@/lib/billing/totals";
import type { InvoiceVat, InvoiceVatTreatment } from "@/lib/billing/vat";

import { OCTOBER, coastlineCard, coastlineUnits, kobo } from "./golden-work";

const STANDARD: InvoiceVat = { treatment: "standard", rateBps: 750 };
const DEDUCTS: ClientTax = { deductsWht: "expected", withholdsVat: false };
const inv0412 = priceWork(
  coastlineUnits(),
  [coastlineCard],
  { id: "c", endDate: null },
  OCTOBER,
).lines;

describe("VAT treatments", () => {
  it.each<[InvoiceVatTreatment, bigint]>([
    ["standard", kobo("44812.50")],
    ["exempt", 0n],
    ["zero_rated", 0n],
    ["not_registered", 0n],
    ["not_charged", 0n],
  ])("%s charges %s kobo of VAT", (treatment, vat) => {
    const t = invoiceTotals(inv0412, { treatment, rateBps: 750 }, DEDUCTS);
    expect(t.vatKobo).toBe(vat);
    expect(t.vatTreatment).toBe(treatment);
    expect(t.totalKobo).toBe(kobo(597500) + vat);
    expect(t.vatRateBps).toBe(treatment === "standard" ? 750 : 0);
    // WHT is on the amount before VAT, whatever the treatment.
    expect(t.expectedWhtKobo).toBe(kobo(11950));
  });

  it("works VAT out once on the invoice, not per line", () => {
    // Three lines of ₦0.10: per-line VAT 0.75 kobo rounds to 1 each (3), once on 30 kobo it is 2.
    const lines = [1, 2, 3].map(() =>
      manualLine({
        description: "x",
        quantity: 1,
        unitRateKobo: 10n,
        serviceType: "services",
        reason: "r",
      }),
    );
    const t = invoiceTotals(lines, STANDARD, DEDUCTS);
    expect(t.vatKobo).toBe(2n);
  });
});

describe("WHT and expected receipts", () => {
  it("a client that doesn't deduct WHT expects the total only", () => {
    const t = invoiceTotals(inv0412, STANDARD, { deductsWht: "not_deducted", withholdsVat: false });
    expect(t.expectedWhtKobo).toBe(0n);
    expect(t.expectedReceipts).toEqual([{ pattern: "full", amountKobo: kobo("642312.50") }]);
  });

  it("a VAT-withholding client that doesn't deduct WHT expects the total less VAT", () => {
    const t = invoiceTotals(inv0412, STANDARD, { deductsWht: "not_deducted", withholdsVat: true });
    expect(t.expectedReceipts).toEqual([
      { pattern: "full", amountKobo: kobo("642312.50") },
      { pattern: "less_wht_and_vat", amountKobo: kobo(597500) },
    ]);
  });

  it("refuses a negative line on an invoice", () => {
    const negative = creditLine(inv0412[0]!);
    expect(() => invoiceTotals([negative], STANDARD, DEDUCTS)).toThrow(/credit note/);
  });
});

describe("credit notes", () => {
  it("a full credit note is exactly minus the invoice", () => {
    const t = invoiceTotals(inv0412, STANDARD, DEDUCTS);
    const c = creditNoteTotals(
      inv0412.map((l) => creditLine(l)),
      t,
      DEDUCTS,
    );
    expect(c.expectedReceipts).toEqual([]);
    expect([c.subtotalKobo, c.vatKobo, c.totalKobo, c.expectedWhtKobo]).toEqual([
      -t.subtotalKobo,
      -t.vatKobo,
      -t.totalKobo,
      -t.expectedWhtKobo,
    ]);
  });

  it("rounds WHT and VAT on negative lines half away from zero", () => {
    const base = manualLine({
      description: "x",
      quantity: 1,
      unitRateKobo: 100025n,
      serviceType: "services",
      reason: "r",
    });
    const credit = creditLine(base, 25n);
    // 25 kobo × 2% = 0.5 kobo → -1 (half away from zero), the mirror of +1.
    expect(credit.amountKobo).toBe(-25n);
    expect(credit.expectedWhtKobo).toBe(-1n);
    expect(lineWht(25n, 200)).toBe(1n);
    // VAT on -₦0.20: -1.5 kobo → -2.
    const baseInvoice = invoiceTotals([base], STANDARD, DEDUCTS);
    expect(creditNoteTotals([creditLine(base, 20n)], baseInvoice, DEDUCTS).vatKobo).toBe(-2n);
    expect(() => creditLine(base, 100026n)).toThrow();
    expect(() => creditLine(credit)).toThrow();
  });

  it("takes the credited lines' share of the invoice VAT when given", () => {
    const t = invoiceTotals(inv0412, STANDARD, DEDUCTS);
    const shares = vatShares(inv0412, t.vatKobo);
    expect(sumKobo(shares)).toBe(t.vatKobo);
    const c = creditNoteTotals([creditLine(inv0412[2]!)], t, DEDUCTS, {
      vatKobo: -shares[2]!,
    });
    expect(c.vatKobo).toBe(-shares[2]!);
    expect(c.totalKobo).toBe(-kobo(22500) - shares[2]!);
  });
});

describe("credit notes never reverse more than the invoice charged", () => {
  it("caps VAT and WHT across several partial credit notes, and the last one takes the rest", () => {
    // A ₦0.20 line at 7.5% VAT: VAT 1.5 → 2 kobo; WHT 2% of 20 kobo = 0.4 → 0.
    const line = manualLine({
      description: "x",
      quantity: 1,
      unitRateKobo: 20n,
      serviceType: "services",
      whtRateBps: 500,
      reason: "r",
    });
    const inv = invoiceTotals([line], STANDARD, DEDUCTS);
    expect([inv.vatKobo, inv.expectedWhtKobo]).toEqual([2n, 1n]);
    // Two credits of 10 kobo: each alone would reverse 0.75 → 1 VAT and 0.5 → 1 WHT.
    const first = creditLine(line, 10n);
    const c1 = creditNoteTotals([first], inv, DEDUCTS);
    expect([c1.vatKobo, c1.expectedWhtKobo]).toEqual([-1n, -1n]);
    const second = creditLine(line, 10n, { amountKobo: 10n, whtKobo: 1n });
    expect(second.expectedWhtKobo).toBe(0n);
    const c2 = creditNoteTotals([second], inv, DEDUCTS, {
      creditedSoFar: { vatKobo: 1n, whtKobo: 1n },
    });
    expect([c2.vatKobo, c2.expectedWhtKobo]).toEqual([-1n, 0n]);
    expect(() => creditLine(line, 1n, { amountKobo: 20n, whtKobo: 1n })).toThrow();
    // A third credit can't reverse VAT that is already gone.
    const c3 = creditNoteTotals([creditLine(line, 10n)], inv, DEDUCTS, {
      creditedSoFar: { vatKobo: 2n, whtKobo: 1n },
    });
    expect([c3.vatKobo, c3.expectedWhtKobo]).toEqual([0n, 0n]);
  });

  it("uses the invoice's VAT rate and treatment, not today's", () => {
    const inv = invoiceTotals(inv0412, STANDARD, DEDUCTS);
    const exempt = invoiceTotals(inv0412, { treatment: "exempt", rateBps: 750 }, DEDUCTS);
    expect(creditNoteTotals([creditLine(inv0412[0]!)], inv, DEDUCTS).vatRateBps).toBe(750);
    expect(creditNoteTotals([creditLine(inv0412[0]!)], exempt, DEDUCTS).vatKobo).toBe(0n);
  });
});

describe("payment terms and due dates", () => {
  it("takes the contract's terms, else the client's, else the company's; 0 is due on receipt", () => {
    expect(paymentTermsDays({ contractDays: 14, clientDays: 45, organisationDays: 30 })).toBe(14);
    expect(paymentTermsDays({ contractDays: null, clientDays: 45, organisationDays: 30 })).toBe(45);
    expect(paymentTermsDays({ contractDays: null, clientDays: null, organisationDays: 30 })).toBe(
      30,
    );
    expect(dueDate("2026-10-31", 30)).toBe("2026-11-30");
    expect(dueDate("2026-10-31", 0)).toBe("2026-10-31");
  });
});

// A small deterministic generator (no Math.random): the loops repeat exactly.
function lcg(seed: number) {
  let s = seed >>> 0;
  return (max: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s % max;
  };
}

describe("properties", () => {
  it("300 random invoices keep every invariant", { timeout: 60_000 }, () => {
    const next = lcg(20261201);
    const bpsChoices = [0, 200, 500, 1000, 2000];
    for (let i = 0; i < 300; i++) {
      const count = 1 + next(8);
      const lines: PricedLine[] = Array.from({ length: count }, (_, j) =>
        manualLine({
          description: `Line ${j}`,
          quantity: 1 + next(40),
          unitRateKobo: BigInt(1 + next(5_000_000)),
          serviceType: "services",
          whtRateBps: bpsChoices[next(bpsChoices.length)]!,
          reason: "r",
          disbursement:
            next(5) === 0
              ? {
                  clientNamedInvoice: true,
                  clientLiable: true,
                  atCost: true,
                  onClientInstruction: true,
                }
              : null,
        }),
      );
      const rateBps = [0, 750, 1000][next(3)]!;
      const vat: InvoiceVat = { treatment: "standard", rateBps };
      const client: ClientTax = { deductsWht: "expected", withholdsVat: next(2) === 0 };
      const t = invoiceTotals(lines, vat, client);
      const c = creditNoteTotals(
        lines.map((l) => creditLine(l)),
        t,
        client,
      );
      const shares = vatShares(lines, t.vatKobo);
      const vatable = sumKobo(lines.filter((l) => l.vatable).map((l) => l.amountKobo));

      expect(t.subtotalKobo, `invoice ${i}: lines sum to the subtotal`).toBe(
        sumKobo(lines.map((l) => l.amountKobo)),
      );
      expect(t.vatKobo, `invoice ${i}: VAT rounds once`).toBe(applyBps(vatable, rateBps));
      expect(t.expectedWhtKobo, `invoice ${i}: WHT per line sums`).toBe(
        sumKobo(lines.map((l) => l.expectedWhtKobo)),
      );
      for (const l of lines) expect(l.expectedWhtKobo).toBe(lineWht(l.amountKobo, l.whtRateBps));
      expect(t.totalKobo).toBe(t.subtotalKobo + t.vatKobo);
      expect([c.totalKobo, c.vatKobo, c.expectedWhtKobo], `invoice ${i}: full credit`).toEqual([
        -t.totalKobo,
        -t.vatKobo,
        -t.expectedWhtKobo,
      ]);
      expect(sumKobo(shares), `invoice ${i}: VAT shares`).toBe(t.vatKobo);
      for (const r of t.expectedReceipts) expect(r.amountKobo >= 0n).toBe(true);
    }
  });
});
