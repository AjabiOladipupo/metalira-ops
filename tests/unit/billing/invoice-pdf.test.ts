/**
 * Slice 6.3: the invoice PDF and its words (docs/PHASE_6.md 6.3, "Choices made" on the invoice
 * PDF, the accountant's answers of 1 Dec 2026). INV-0412 (golden, Coastline) renders as a PDF
 * whose text holds the totals to the kobo, "Use INV-0412 as the transfer narration", the
 * company's account number printed in full exactly once and masked nowhere, the ₦ sign, and a
 * long client name whole. The pure view prints the exempt, zero-rated and small-business wording,
 * no VAT line where there is none, and "Less: VAT withheld at source" for a VAT-withholding
 * client. An SVG logo is left out (only a PNG prints).
 */
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";

import golden from "../../../fixtures/october-2026-golden.json";
import {
  depositDateLine,
  finalInvoiceRows,
  formatAccountNumber,
  invoiceDocumentView,
  invoiceFileName,
  printedQuantity,
  printedRate,
  type InvoiceDocumentInput,
} from "@/lib/billing/invoice-document";
import { SMALL_BUSINESS_FOOTER, SMALL_BUSINESS_FOOTER_V1 } from "@/lib/billing/vat";
import { parseNairaToKobo, type Kobo } from "@/lib/money";
import { renderInvoicePdf } from "@/server/business/invoicing/invoice-pdf";
import { pdfWordParts } from "@/server/pdf/fonts";
import { logoPrintsOnPdf } from "@/server/pdf/logo";

const kobo = (naira: number): Kobo => parseNairaToKobo(String(naira));
const inv0412 = golden.invoices.find((i) => i.number === "INV-0412")!;

const ACCOUNT = "0123454410";

function coastline(overrides: Partial<InvoiceDocumentInput> = {}): InvoiceDocumentInput {
  return {
    number: "INV-0412",
    issueDate: "2026-10-31",
    dueDate: "2026-11-30",
    termsDays: 30,
    periodFrom: "2026-10-01",
    periodTo: "2026-10-31",
    supplier: {
      legalName: "Adebayo Facility Services Ltd",
      tradingName: "Adebayo FS",
      rcNumber: "1234567",
      tin: "12345678-0001",
      address: "12 Admiralty Way, Lekki Phase 1, Lagos",
    },
    billTo: {
      legalName: "Coastline Logistics Nigeria Ltd",
      address: "4 Wharf Road, Apapa, Lagos",
      tin: "98765432-0001",
    },
    contract: { reference: "CTR-0007", name: "Apapa Warehouse 3 guarding" },
    lines: [
      {
        description: "Guard · Day shifts, 1–31 Oct 2026 · Apapa Warehouse 3",
        sourceSummary: "22 approved shifts",
        kind: "work",
        unit: "shift",
        quantity: "22",
        unitRateKobo: kobo(12500),
        amountKobo: kobo(275000),
        vatable: true,
        disbursement: false,
        manualReason: null,
      },
      {
        description: "Guard · Night shifts, 1–31 Oct 2026 · Apapa Warehouse 3",
        sourceSummary: "20 approved shifts",
        kind: "work",
        unit: "shift",
        quantity: "20",
        unitRateKobo: kobo(15000),
        amountKobo: kobo(300000),
        vatable: true,
        disbursement: false,
        manualReason: null,
      },
      {
        description: "Guard · Night overtime, 1–31 Oct 2026 · Apapa Warehouse 3",
        sourceSummary: "12 h overtime",
        kind: "overtime",
        unit: "overtime_hour",
        quantity: "720 min",
        unitRateKobo: kobo(1875),
        amountKobo: kobo(22500),
        vatable: true,
        disbursement: false,
        manualReason: null,
      },
    ],
    vatTreatment: "standard",
    vatRateBps: 750,
    vatReference: null,
    subtotalKobo: kobo(inv0412.subtotal),
    vatKobo: kobo(inv0412.vat),
    totalKobo: kobo(inv0412.total),
    expectedWhtKobo: kobo(11950),
    expectedVatWithheldKobo: 0n,
    clientDeductsWht: "expected",
    clientWithholdsVat: false,
    bank: {
      bankName: "GTBank",
      accountName: "Adebayo Facility Services Ltd",
      accountNumber: ACCOUNT,
    },
    ...overrides,
  };
}

async function pdfText(bytes: Uint8Array): Promise<string> {
  const doc = await getDocument({ data: bytes.slice(), useSystemFonts: false }).promise;
  const parts: string[] = [];
  for (let n = 1; n <= doc.numPages; n += 1) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    parts.push(content.items.map((item) => ("str" in item ? item.str : "")).join(" "));
  }
  await doc.destroy();
  // One space between words, whatever the PDF's runs were; pdf.js splits a kerned amount into
  // two items ("₦597" ",500.00") that sit on one line, so no space goes before a comma.
  return parts.join(" ").replace(/\s+/g, " ").replace(/ ,/g, ",");
}

describe("INV-0412 as a PDF", () => {
  let text: string;

  it("renders", async () => {
    const bytes = await renderInvoicePdf(coastline(), { madeOn: "2026-10-31" });
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    expect(bytes.length).toBeLessThan(5 * 1024 * 1024);
    text = await pdfText(bytes);
  }, 30_000);

  it("prints the golden totals to the kobo, with the ₦ sign", () => {
    expect(text).toContain("₦597,500.00");
    expect(text).toContain("₦44,812.50");
    expect(text).toContain("₦642,312.50");
    expect(text).toContain("VAT 7.5%");
    expect(text).toContain("₦275,000.00");
    expect(text).toContain("₦12,500.00 / shift");
    // Qty x Rate reads as the amount: 12 h x ₦1,875.00 / h = ₦22,500.00.
    expect(text).toContain("12 h ₦1,875.00 / h ₦22,500.00");
  });

  it("prints what NTA s.153 asks for: supplier TIN and RC, number, period, client, VAT apart", () => {
    for (const words of [
      "Adebayo Facility Services Ltd",
      "RC 1234567 · TIN 12345678-0001",
      "INV-0412 · 31 Oct 2026",
      "Due 30 Nov 2026",
      "Coastline Logistics Nigeria Ltd",
      "TIN 98765432-0001",
      "1–31 Oct 2026",
      "22 approved shifts",
      "Subtotal",
      "Total due",
    ]) {
      expect(text, words).toContain(words);
    }
  });

  it("says to use the invoice number as the transfer narration", () => {
    expect(text).toContain("Use INV-0412 as the transfer narration");
  });

  it("prints the account number in full exactly once and masks it nowhere", () => {
    const digits = text.replace(/[^\d ]/g, " ");
    expect(text.split("0123 454 410").length - 1).toBe(1);
    expect(digits).not.toContain("4410 ");
    expect(text).not.toContain("••••");
    expect(text).toContain("GTBank");
  });

  it("notes the expected WHT for a client expected to deduct it", () => {
    expect(text).toContain("If you deduct WHT: ₦11,950.00; please send the credit note.");
  });
});

describe("long names", () => {
  it("keeps a long client name whole and a very long word in pieces", async () => {
    const name =
      "The Federal Ministry of Humanitarian Affairs, Disaster Management and Social Development Lagos Liaison Office";
    const bytes = await renderInvoicePdf(
      coastline({ billTo: { legalName: name, address: null, tin: null } }),
      { madeOn: "2026-10-31" },
    );
    const text = await pdfText(bytes);
    expect(text.replace(/\s+/g, "")).toContain(name.replace(/\s+/g, ""));
    expect(pdfWordParts("Coastline")).toEqual(["Coastline"]);
    expect(pdfWordParts("A".repeat(40)).join("")).toBe("A".repeat(40));
    expect(pdfWordParts("A".repeat(40)).length).toBeGreaterThan(1);
  }, 30_000);
});

describe("the invoice's words (accountant's answers, 1 Dec 2026)", () => {
  it("has no VAT line and the small-business footer for a company not VAT registered", () => {
    const view = invoiceDocumentView(
      coastline({
        vatTreatment: "not_registered",
        vatKobo: 0n,
        totalKobo: kobo(inv0412.subtotal),
        // AC.2: posted while the company's declaration met all three conditions.
        smallBusinessFooter: SMALL_BUSINESS_FOOTER,
      }),
    );
    expect(view.totals.map((r) => r.label)).toEqual(["Subtotal", "Total due"]);
    expect(view.vatNote).toBe("VAT Exempt – Small Business (NTA 2025)");
    expect(JSON.stringify(view.totals)).not.toMatch(/VAT 0|VAT ₦0/);
  });

  it("prints no exemption wording when the declaration didn't qualify (AC.2)", () => {
    const view = invoiceDocumentView(
      coastline({
        vatTreatment: "not_registered",
        vatKobo: 0n,
        totalKobo: kobo(inv0412.subtotal),
        smallBusinessFooter: "",
      }),
    );
    expect(view.totals.map((r) => r.label)).toEqual(["Subtotal", "Total due"]);
    expect(view.vatNote).toBeNull();
  });

  it("keeps the 1 Dec 2026 footer on an invoice posted before AC.2", () => {
    const view = invoiceDocumentView(
      coastline({
        vatTreatment: "not_registered",
        vatKobo: 0n,
        totalKobo: kobo(inv0412.subtotal),
        smallBusinessFooter: null,
      }),
    );
    expect(view.vatNote).toBe(SMALL_BUSINESS_FOOTER_V1);
  });

  it("prints the small-business footer on the PDF, en dash included (AC.2)", async () => {
    const bytes = await renderInvoicePdf(
      coastline({
        vatTreatment: "not_registered",
        vatKobo: 0n,
        totalKobo: kobo(inv0412.subtotal),
        smallBusinessFooter: SMALL_BUSINESS_FOOTER,
      }),
      { madeOn: "2026-12-04" },
    );
    const text = (await pdfText(bytes)).replace(/\s+/g, "");
    expect(text).toContain("VATExempt–SmallBusiness(NTA2025)");
    expect(text).not.toContain("Supplierisasmallbusiness");
  }, 30_000);

  it("prints nothing about VAT exemption for a standard invoice", () => {
    const view = invoiceDocumentView(coastline({ smallBusinessFooter: SMALL_BUSINESS_FOOTER }));
    expect(view.vatNote).toBeNull();
  });

  it("prints the exempt wording with the mission's reference and no VAT line", () => {
    const view = invoiceDocumentView(
      coastline({ vatTreatment: "exempt", vatReference: "DM-2026-114", vatKobo: 0n }),
    );
    expect(view.totals.map((r) => r.label)).toEqual(["Subtotal", "Total due"]);
    expect(view.vatNote).toContain("Exempt supply (diplomatic mission)");
    expect(view.vatNote).toContain("Reference DM-2026-114.");
  });

  it("prints VAT 0.00% and the zero-rated wording for a humanitarian project", () => {
    const view = invoiceDocumentView(
      coastline({ vatTreatment: "zero_rated", vatReference: "NRS-ZR-77", vatKobo: 0n }),
    );
    expect(view.totals.map((r) => r.label)).toEqual(["Subtotal", "VAT 0.00%", "Total due"]);
    expect(view.vatNote).toContain("0.00% (zero-rated, humanitarian project)");
    expect(view.vatNote).toContain("Reference NRS-ZR-77.");
  });

  it("prints no VAT line and no unsupported wording when a standard contract has VAT off", () => {
    const view = invoiceDocumentView(coastline({ vatTreatment: "not_charged", vatKobo: 0n }));
    expect(view.totals.map((r) => r.label)).toEqual(["Subtotal", "Total due"]);
    expect(view.vatNote).toBeNull();
  });

  it("shows the gross VAT and 'Less: VAT withheld at source' for a VAT-withholding client", () => {
    const view = invoiceDocumentView(
      coastline({ clientWithholdsVat: true, expectedVatWithheldKobo: kobo(inv0412.vat) }),
    );
    expect(view.totals.find((r) => r.label === "VAT 7.5%")?.value).toBe("₦44,812.50");
    expect(view.paymentBreakdown.map((r) => [r.label, r.value])).toEqual([
      ["Total due", "₦642,312.50"],
      ["Less: VAT withheld at source", "−₦44,812.50"],
      ["Less: WHT deducted at source", "−₦11,950.00"],
      ["To transfer", "₦585,550.00"],
    ]);
    expect(view.amountToPayKobo).toBe(kobo(585550));
    expect(view.whtNote).toBe("Please send the WHT credit note for the WHT deducted.");
    // AC.1, the accountant's answer 10: the proof of VAT withheld it is asked for.
    expect(view.vatProofNote).toBe(
      "Please send a VAT withholding schedule or remittance receipt (or the TaxPro-Max VAT credit note) showing our TIN, INV-0412 and the VAT amount of ₦44,812.50.",
    );
  });

  it("asks no proof of VAT withheld from a client that doesn't withhold VAT", () => {
    expect(invoiceDocumentView(coastline()).vatProofNote).toBeNull();
  });

  it("prints the recorded reason when a standard contract has VAT off (AC.1, answer 9)", () => {
    const exempt = invoiceDocumentView(
      coastline({ vatTreatment: "not_charged", vatKobo: 0n, vatOffBasis: "exempt_supply" }),
    );
    expect(exempt.totals.map((r) => r.label)).toEqual(["Subtotal", "Total due"]);
    expect(exempt.vatNote).toBe("VAT Exempt Supply.");
    const other = invoiceDocumentView(
      coastline({
        vatTreatment: "not_charged",
        vatKobo: 0n,
        vatOffBasis: "other",
        vatOffNote: "Supply made outside Nigeria",
      }),
    );
    expect(other.vatNote).toBe("VAT not charged: Supply made outside Nigeria");
    // The reason prints only on a not_charged invoice.
    expect(invoiceDocumentView(coastline({ vatOffBasis: "exempt_supply" })).vatNote).toBeNull();
  });

  it("leaves WHT out of the breakdown for a VAT-withholding client that doesn't deduct WHT", () => {
    const view = invoiceDocumentView(
      coastline({
        clientWithholdsVat: true,
        expectedVatWithheldKobo: kobo(inv0412.vat),
        clientDeductsWht: "not_deducted",
      }),
    );
    expect(view.paymentBreakdown.map((r) => [r.label, r.value])).toEqual([
      ["Total due", "₦642,312.50"],
      ["Less: VAT withheld at source", "−₦44,812.50"],
      ["To transfer", "₦597,500.00"],
    ]);
    expect(view.whtNote).toBe("WHT not expected.");
  });

  it("prints no breakdown for a VAT-withholding client when there is no VAT", () => {
    const view = invoiceDocumentView(
      coastline({
        vatTreatment: "not_registered",
        vatKobo: 0n,
        totalKobo: kobo(inv0412.subtotal),
        clientWithholdsVat: true,
        expectedVatWithheldKobo: 0n,
      }),
    );
    expect(view.paymentBreakdown).toEqual([]);
    expect(view.amountToPayKobo).toBe(kobo(inv0412.subtotal));
  });

  it("prints hourly quantities in hours against a per-hour rate", () => {
    expect(printedQuantity({ unit: "hour", quantity: "1,440 min" })).toBe("24 h");
    expect(printedQuantity({ unit: "hour", quantity: "750 min" })).toBe("12 h 30 min");
    expect(printedQuantity({ unit: "shift", quantity: "22" })).toBe("22");
    expect(printedRate({ unit: "hour", unitRateKobo: kobo(1500) })).toBe("₦1,500.00 / h");
    expect(printedRate({ unit: "manual", unitRateKobo: kobo(5000) })).toBe("₦5,000.00");
  });

  it("says WHT isn't expected for a client that doesn't deduct it", () => {
    const view = invoiceDocumentView(coastline({ clientDeductsWht: "not_deducted" }));
    expect(view.whtNote).toBe("WHT not expected.");
    expect(view.amountToPayKobo).toBe(kobo(inv0412.total));
  });

  it("formats NUBANs and file names", () => {
    expect(formatAccountNumber("0123454410")).toBe("0123 454 410");
    expect(invoiceFileName("INV-0412")).toBe("INV-0412.pdf");
  });
});

describe("the logo", () => {
  it("prints a PNG and leaves an SVG out", () => {
    expect(logoPrintsOnPdf("org/logo.png")).toBe(true);
    expect(logoPrintsOnPdf("org/logo.PNG")).toBe(true);
    expect(logoPrintsOnPdf("org/logo.svg")).toBe(false);
    expect(logoPrintsOnPdf(null)).toBe(false);
  });
});

describe("deposits and the final invoice (FP.5, accountant's answers 4 and 8)", () => {
  const deduction = {
    description: "Less: Advance Deposit for Office cleaning (INV-0401)",
    sourceSummary: "Deposit INV-0401",
    kind: "deposit_deduction" as const,
    unit: "deposit_deduction" as const,
    quantity: "1",
    unitRateKobo: -kobo(200000),
    amountKobo: -kobo(200000),
    vatable: true,
    disbursement: false,
    manualReason: null,
    deductionVatKobo: -kobo(15000),
  };

  function finalInvoice(overrides: Partial<InvoiceDocumentInput> = {}): InvoiceDocumentInput {
    const base = coastline();
    // INV-0412's ₦597,500.00 less a ₦200,000.00 deposit (₦15,000.00 VAT already invoiced).
    return coastline({
      lines: [...base.lines, deduction],
      subtotalKobo: kobo(397500),
      vatKobo: kobo(inv0412.vat) - kobo(15000),
      totalKobo: kobo(397500) + kobo(inv0412.vat) - kobo(15000),
      ...overrides,
    });
  }

  it("shows the gross sum, the deposit with its VAT and the net balance (answer 4)", () => {
    const lines = finalInvoice().lines;
    expect(finalInvoiceRows(lines, true)).toEqual([
      { label: "Gross contract sum", value: "₦597,500.00" },
      {
        label:
          "Less: Advance Deposit for Office cleaning (INV-0401) (VAT ₦15,000.00 already invoiced)",
        value: "−₦200,000.00",
      },
      { label: "Net balance", value: "₦397,500.00" },
    ]);
    const view = invoiceDocumentView(finalInvoice());
    expect(view.totals.map((r) => r.label)).toEqual([
      "Gross contract sum",
      "Less: Advance Deposit for Office cleaning (INV-0401) (VAT ₦15,000.00 already invoiced)",
      "Net balance",
      "VAT 7.5%",
      "Total due",
    ]);
    expect(view.totals.map((r) => r.label)).not.toContain("Subtotal");
  });

  it("prints no rows for an invoice without a deduction", () => {
    expect(finalInvoiceRows(coastline().lines, true)).toEqual([]);
  });

  it("names no VAT on the deduction for a company that prints no VAT line", () => {
    const rows = finalInvoiceRows(finalInvoice().lines, false);
    expect(rows[1]?.label).toBe("Less: Advance Deposit for Office cleaning (INV-0401)");
    expect(JSON.stringify(rows)).not.toMatch(/VAT/);
  });

  it("prints the final invoice's rows on the PDF", async () => {
    const text = await pdfText(await renderInvoicePdf(finalInvoice(), { madeOn: "2026-12-05" }));
    expect(text).toContain("Gross contract sum");
    expect(text).toContain("Net balance");
    expect(text).toContain("₦397,500.00");
  });

  it("dates a deposit by its payment, or by its billing (answers 7 and 8)", () => {
    expect(depositDateLine({ deposit: null, periodFrom: "2026-12-01" })).toBeNull();
    expect(depositDateLine({ deposit: { paidOn: null }, periodFrom: "2026-12-01" })).toBe(
      "Advance deposit · billed 1 Dec 2026",
    );
    expect(depositDateLine({ deposit: { paidOn: "2026-11-28" }, periodFrom: "2026-12-01" })).toBe(
      "Advance deposit · date of payment 28 Nov 2026",
    );
    const view = invoiceDocumentView(
      coastline({
        deposit: { paidOn: "2026-11-28" },
        lines: [
          {
            description: "Advance Deposit for Office cleaning",
            sourceSummary: "Advance deposit",
            kind: "deposit",
            unit: "deposit",
            quantity: "1",
            unitRateKobo: kobo(200000),
            amountKobo: kobo(200000),
            vatable: true,
            disbursement: false,
            manualReason: null,
          },
        ],
        subtotalKobo: kobo(200000),
        vatKobo: kobo(15000),
        totalKobo: kobo(215000),
      }),
    );
    expect(view.workPeriod).toBe("Advance deposit · date of payment 28 Nov 2026");
    expect(view.totals.map((r) => r.label)).toEqual(["Subtotal", "VAT 7.5%", "Total due"]);
  });
});
