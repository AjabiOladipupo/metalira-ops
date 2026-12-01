/**
 * Slice 6.0 Accept: the engine reproduces INV-0412, INV-0413 and INV-0414 of
 * fixtures/october-2026-golden.json to the kobo (subtotal, VAT and total), from Work Units and
 * rate cards (tests/unit/billing/golden-work.ts), and the worked check in docs/PHASE_6.md
 * (expected WHT and the three expected receipts).
 */
import { describe, expect, it } from "vitest";

import golden from "../../../fixtures/october-2026-golden.json";
import { billingPeriods } from "@/lib/billing/periods";
import { priceFixedMonthly, priceWork } from "@/lib/billing/pricing";
import { invoiceTotals, type ClientTax } from "@/lib/billing/totals";
import { VAT_RATE_V1, type InvoiceVat } from "@/lib/billing/vat";

import {
  OCTOBER,
  coastlineCard,
  coastlineUnits,
  greenfieldCard,
  kobo,
  marinaCard,
  marinaUnits,
} from "./golden-work";

const VAT: InvoiceVat = { treatment: "standard", rateBps: VAT_RATE_V1.rateBps };
const DEDUCTS: ClientTax = { deductsWht: "expected", withholdsVat: false };

function goldenInvoice(number: string) {
  const inv = golden.invoices.find((i) => i.number === number);
  if (!inv) throw new Error(`${number} is not in the golden fixture`);
  return { subtotal: kobo(inv.subtotal), vat: kobo(inv.vat), total: kobo(inv.total) };
}

describe("INV-0412 Coastline", () => {
  const priced = priceWork(
    coastlineUnits(),
    [coastlineCard],
    { id: "ctr-coastline", endDate: null },
    OCTOBER,
  );

  it("prices 22 day shifts, 20 night shifts and 12 h of night overtime", () => {
    expect(priced.heldOut).toEqual([]);
    expect(
      priced.lines.map((l) => [
        l.description,
        l.quantity,
        l.unitRateKobo,
        l.amountKobo,
        l.expectedWhtKobo,
      ]),
    ).toEqual([
      [
        "Guard · Day shifts, 1–31 Oct 2026 · Apapa Warehouse 3",
        "22",
        kobo(12500),
        kobo(275000),
        kobo(5500),
      ],
      [
        "Guard · Night shifts, 1–31 Oct 2026 · Apapa Warehouse 3",
        "20",
        kobo(15000),
        kobo(300000),
        kobo(6000),
      ],
      [
        "Guard · Night overtime, 1–31 Oct 2026 · Apapa Warehouse 3",
        "12 h",
        kobo(1875),
        kobo(22500),
        kobo(450),
      ],
    ]);
    expect(priced.lines.map((l) => l.sourceSummary)).toEqual([
      "22 approved shifts",
      "20 approved shifts",
      "12 h on 12 approved shifts",
    ]);
    expect(priced.lines.map((l) => l.sources.length)).toEqual([22, 20, 12]);
  });

  it("totals ₦597,500 + ₦44,812.50 VAT = ₦642,312.50, expected WHT ₦11,950", () => {
    const t = invoiceTotals(priced.lines, VAT, DEDUCTS);
    const g = goldenInvoice("INV-0412");
    expect([t.subtotalKobo, t.vatKobo, t.totalKobo]).toEqual([g.subtotal, g.vat, g.total]);
    expect(t.expectedWhtKobo).toBe(kobo(11950));
    expect(t.expectedReceipts).toEqual([
      { pattern: "full", amountKobo: kobo("642312.50") },
      { pattern: "less_wht", amountKobo: kobo("630362.50") },
    ]);
  });

  it("a VAT-withholding client also expects ₦585,550 (less WHT and VAT)", () => {
    const t = invoiceTotals(priced.lines, VAT, { deductsWht: "expected", withholdsVat: true });
    expect(t.expectedVatWithheldKobo).toBe(kobo("44812.50"));
    expect(t.expectedReceipts.at(-1)).toEqual({
      pattern: "less_wht_and_vat",
      amountKobo: kobo(585550),
    });
  });
});

describe("INV-0413 Marina", () => {
  it("prices 22,800 minutes at ₦1,100 an hour: ₦418,000 + ₦31,350 = ₦449,350", () => {
    const { lines, heldOut } = priceWork(
      marinaUnits(),
      [marinaCard],
      { id: "ctr-marina", endDate: null },
      OCTOBER,
    );
    expect(heldOut).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      description: "Cleaner hours, 1–31 Oct 2026 · Marina Towers",
      quantity: "22,800 min",
      unit: "hour",
      amountKobo: kobo(418000),
    });
    const t = invoiceTotals(lines, VAT, DEDUCTS);
    const g = goldenInvoice("INV-0413");
    expect([t.subtotalKobo, t.vatKobo, t.totalKobo]).toEqual([g.subtotal, g.vat, g.total]);
  });
});

describe("INV-0414 Greenfield", () => {
  it("bills October of a fixed monthly ₦396,000: + ₦29,700 = ₦425,700; less 2% WHT ₦417,780", () => {
    const periods = billingPeriods(
      { billingFrequency: "monthly", goLiveDate: "2026-09-01", endDate: null },
      "2026-10-31",
    );
    expect(periods.at(-1)).toEqual(OCTOBER);
    const { lines, unpriced } = priceFixedMonthly(
      { id: "ctr-greenfield", endDate: null },
      [greenfieldCard],
      OCTOBER,
    );
    expect(unpriced).toEqual([]);
    expect(lines.map((l) => [l.description, l.quantity, l.amountKobo])).toEqual([
      ["Facility services, 1–31 Oct 2026", "1 month", kobo(396000)],
    ]);
    expect(lines[0]?.sources).toEqual([
      { kind: "fixed_period", contractId: "ctr-greenfield", from: "2026-10-01", to: "2026-10-31" },
    ]);
    const t = invoiceTotals(lines, VAT, DEDUCTS);
    const g = goldenInvoice("INV-0414");
    expect([t.subtotalKobo, t.vatKobo, t.totalKobo]).toEqual([g.subtotal, g.vat, g.total]);
    expect(t.expectedWhtKobo).toBe(kobo(7920));
    expect(t.expectedReceipts[1]).toEqual({ pattern: "less_wht", amountKobo: kobo(417780) });
  });
});
