/**
 * Slice PDF.1 (owner, 17 Dec 2026): every company PDF in every style and with any readable
 * colours prints exactly the words it printed before PDF.1, in the same order, on the same number
 * of pages for the one-page documents, with the footer (and "Page x of y") the earlier PDFs dropped.
 * `baseline-text.json` holds that text: rendered from the templates as they were before PDF.1, with
 * only the footer moved so it prints. Metalira's own subscription invoice keeps the Metalira look.
 */
import { describe, expect, it } from "vitest";

import { DEFAULT_DOCUMENT_STYLE, DOCUMENT_STYLES, type DocumentStyle } from "@/lib/pdf-theme";
import { renderCreditNotePdf } from "@/server/business/collections/credit-note-documents";
import { renderReceiptPdf } from "@/server/business/collections/receipt-pdf";
import { renderInvoicePdf } from "@/server/business/invoicing/invoice-pdf";
import { renderPayslipPdf } from "@/server/payroll/payslip-pdf";
import { renderServiceReportPdf } from "@/server/reports/service-report-pdf";

import baseline from "./baseline-text.json";
import { pdfPages } from "./extract";
import * as S from "./samples";

const COLOURS = {
  default: DEFAULT_DOCUMENT_STYLE,
  // A dark Main (white text) with a burnt-orange Accent and a mint Soft.
  teal: { main: "#0F4C5C", accent: "#C2410C", soft: "#EEF6F4" },
  // A light Main (black text on it), a blue Accent and a cream Soft.
  sun: { main: "#F2C14E", accent: "#1D4ED8", soft: "#FFF7E0" },
} as const;

type Render = (style: DocumentStyle) => Promise<Uint8Array>;

const DOCUMENTS: Record<keyof typeof baseline, Render> = {
  "invoice.golden": (d) => renderInvoicePdf(S.coastline(), { madeOn: S.MADE_ON, documentStyle: d }),
  "invoice.final": (d) =>
    renderInvoicePdf(S.finalInvoice(), { madeOn: S.MADE_ON, documentStyle: d }),
  "invoice.vatWithholding": (d) =>
    renderInvoicePdf(S.vatWithholding(), { madeOn: S.MADE_ON, documentStyle: d }),
  "invoice.withheldBank": (d) =>
    renderInvoicePdf(S.withheldBank(), { madeOn: S.MADE_ON, documentStyle: d }),
  "invoice.long": (d) => renderInvoicePdf(S.longInvoice(), { madeOn: S.MADE_ON, documentStyle: d }),
  creditNote: (d) =>
    renderCreditNotePdf(S.creditNote(), { logoPng: null, madeOn: S.MADE_ON, documentStyle: d }),
  receipt: (d) => renderReceiptPdf(S.receipt(), { madeOn: S.MADE_ON, documentStyle: d }),
  "receipt.cancelled": (d) =>
    renderReceiptPdf(S.cancelledReceipt(), { madeOn: S.MADE_ON, documentStyle: d }),
  payslip: (d) => renderPayslipPdf(S.payslip(), { madeOn: S.MADE_ON, documentStyle: d }),
  serviceReport: (d) =>
    renderServiceReportPdf(S.serviceReport(), {
      logoPng: null,
      madeOn: S.MADE_ON,
      documentStyle: d,
    }),
};

const joined = (pages: readonly string[]) => pages.join(" ");

/** Each document's footer, as printed at the end of every page. */
const FOOTER: Record<keyof typeof baseline, RegExp> = {
  "invoice.golden":
    /Adebayo Facility Services Ltd · made with Metalira Ops on 31 Oct 2026 Page \d+ of \d+$/,
  "invoice.final":
    /Adebayo Facility Services Ltd · made with Metalira Ops on 31 Oct 2026 Page \d+ of \d+$/,
  "invoice.vatWithholding":
    /Adebayo Facility Services Ltd · made with Metalira Ops on 31 Oct 2026 Page \d+ of \d+$/,
  "invoice.withheldBank":
    /Adebayo Facility Services Ltd · made with Metalira Ops on 31 Oct 2026 Page \d+ of \d+$/,
  "invoice.long":
    /Adebayo Facility Services Ltd · made with Metalira Ops on 31 Oct 2026 Page \d+ of \d+$/,
  creditNote: /CN-0003 · credits INV-0412 Made 31 Oct 2026$/,
  receipt: /Adebayo Facility Services Ltd · made with Metalira Ops on 31 Oct 2026 Page \d+ of \d+$/,
  "receipt.cancelled":
    /Adebayo Facility Services Ltd · made with Metalira Ops on 31 Oct 2026 Page \d+ of \d+$/,
  payslip:
    /Coastline Guards · made with Metalira Ops on 31 Oct 2026 Keep this payslip\. Questions go to HR\.$/,
  serviceReport: /Adebayo FS · made with Metalira Ops on 31 Oct 2026 Page \d+ of \d+$/,
};

/** The words on the pages without their footers, which every page must end with. */
function body(name: keyof typeof baseline, pages: readonly string[]): string {
  return (
    pages
      .map((p, i) => {
        expect(p, `page ${i + 1} ends with the footer`).toMatch(FOOTER[name]);
        if (/Page \d+ of \d+$/.test(p))
          expect(p).toMatch(new RegExp(`Page ${i + 1} of ${pages.length}$`));
        const text = p.replace(FOOTER[name], "").trim();
        // A table head repeated at the top of a later page is the same head, not new words.
        return i > 0 ? text.replace(/^Description Qty Rate Amount /, "") : text;
      })
      .filter((p) => p.length > 0)
      .join(" ")
      // pdfjs splits a run where a font kerns ("₦597 ,500.00" in Inter): the same characters.
      .replace(/ ,/g, ",")
  );
}

/** The golden one-page documents stay on one page in every style. */
const ONE_PAGE = new Set<keyof typeof baseline>([
  "invoice.golden",
  "invoice.withheldBank",
  "creditNote",
  "receipt",
  "receipt.cancelled",
  "payslip",
]);

describe.each(DOCUMENT_STYLES)("the %s style", (style) => {
  describe.each(Object.keys(COLOURS) as (keyof typeof COLOURS)[])("with %s colours", (set) => {
    const choice: DocumentStyle = { ...COLOURS[set], style };
    it.each(Object.keys(DOCUMENTS) as (keyof typeof baseline)[])(
      "%s prints the same words in the same order, with the footer on every page",
      async (name) => {
        const pages = await pdfPages(await DOCUMENTS[name](choice));
        const before = baseline[name];
        expect(body(name, pages)).toBe(body(name, before));
        if (ONE_PAGE.has(name)) expect(pages).toHaveLength(1);
        // Classic draws a one-page document as before PDF.1: the same text, footer included.
        if (style === "classic" && before.length === 1) expect(joined(pages)).toBe(joined(before));
      },
      30_000,
    );
  });
});

describe("the long invoice", () => {
  it.each(DOCUMENT_STYLES)(
    "repeats the table head on every page in %s",
    async (style) => {
      const pages = await pdfPages(
        await DOCUMENTS["invoice.long"]({ ...DEFAULT_DOCUMENT_STYLE, style }),
      );
      expect(pages.length).toBeGreaterThan(1);
      // Every page holding lines starts them under the table head.
      for (const p of pages.filter((x) => x.includes("Guard ·"))) {
        expect(p).toContain("Description Qty Rate Amount Guard ·");
      }
    },
    30_000,
  );
});

describe("an unreadable stored choice", () => {
  it("prints with the defaults rather than failing", async () => {
    const bad = { style: "classic", main: "#777777", accent: "#FFFF00", soft: "#000000" } as const;
    const pages = await pdfPages(
      await renderInvoicePdf(S.coastline(), { madeOn: S.MADE_ON, documentStyle: bad }),
    );
    expect(joined(pages)).toBe(joined(baseline["invoice.golden"]));
  });
});
