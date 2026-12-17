import "server-only";

import { Document, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";

import { formatDate } from "@/lib/dates";
import {
  receiptDocumentView,
  type ReceiptDocumentInput,
  type ReceiptDocumentView,
} from "@/lib/billing/receipt-document";
import type { DocumentStyle } from "@/lib/pdf-theme";
import { registerPdfFonts } from "@/server/pdf/fonts";
import { DocFooter, DocHeader, TopStrip, resolveTheme, rowStyle } from "@/server/pdf/theme";

/**
 * A receipt as a PDF (slice 6.6), laid out as on the Simulate board and beside the invoice PDF
 * (src/server/business/invoicing/invoice-pdf.tsx): the company (PNG logo, legal name, RC, TIN,
 * address), "Receipt RCT-0001 · 30 Oct 2026", Received from, Amount, the date received, what it
 * paid (each invoice, WHT and VAT withheld, paid in full or still due), credit kept, and "Method:
 * Bank transfer to GTBank ••••4410" (masked, decision 17). Words and figures come from
 * src/lib/billing/receipt-document.ts. No illustration (DESIGN_SYSTEM "Illustrations").
 *
 * A cancelled receipt's stored PDF stays as it was made: it says what was received at the time.
 * Slice 6.10: downloading a cancelled receipt renders a copy marked "Cancelled" on the fly (never
 * stored), and a replacement receipt names the receipt it replaces.
 *
 * Slice PDF.1: drawn in the company's PDF style and colours as they stood when the receipt was
 * issued (src/server/pdf/theme.tsx); the words, figures and their order never change.
 */

/** Geometry this document keeps in every style (the look comes from src/server/pdf/theme.tsx). */
const g = StyleSheet.create({
  summary: { marginTop: 22, flexDirection: "row", gap: 16 },
  summaryCol: { flex: 1 },
  amount: { fontSize: 18, lineHeight: 1.2, fontWeight: 700, marginTop: 2 },
  cInvoice: { flex: 1, paddingRight: 8 },
  cAmount: { width: 110, textAlign: "right", paddingLeft: 4 },
  // Slice 6.10: a cancelled receipt's copy is marked so it can't pass as one that stands. Always
  // ink, whatever the company's colours.
  cancelled: {
    marginTop: 18,
    padding: 12,
    borderWidth: 2,
    borderColor: "#0A0A0A",
    borderRadius: 8,
  },
  cancelledMark: {
    fontSize: 16,
    lineHeight: 1.2,
    fontWeight: 700,
    letterSpacing: 2,
    textTransform: "uppercase",
    marginBottom: 2,
  },
});

export interface ReceiptPdfOptions {
  /** The company's logo as PNG bytes (an SVG logo is left out: the name stands alone). */
  logoPng?: Uint8Array | null;
  /** When the PDF is made, for the footer. */
  madeOn: string;
  /**
   * The company's PDF style and colours in force when the receipt was issued (slice PDF.1;
   * src/server/pdf/document-style.ts), for the stored PDF and a cancelled copy alike.
   */
  documentStyle?: DocumentStyle | null;
}

export function ReceiptDocument({
  view,
  options,
}: {
  view: ReceiptDocumentView;
  options: ReceiptPdfOptions;
}) {
  const { s } = resolveTheme(options.documentStyle);
  return (
    <Document
      title={view.numberLine}
      author={view.supplierName}
      creator="Metalira Ops"
      producer="Metalira Ops"
    >
      <Page size="A4" style={s.page}>
        <TopStrip s={s} />
        <DocHeader
          s={s}
          logoPng={options.logoPng}
          name={view.supplierName}
          details={[
            view.supplierTradingName ? `Trading as ${view.supplierTradingName}` : null,
            view.supplierIds || null,
            view.supplierAddress,
          ]}
          title={view.title}
          lines={[{ text: view.numberLine }]}
          titleWidth={170}
        />

        {view.cancelledLine ? (
          <View style={g.cancelled}>
            <Text style={g.cancelledMark}>Cancelled</Text>
            <Text>{view.cancelledLine}</Text>
          </View>
        ) : null}
        {view.replacesLine ? <Text style={s.note}>{view.replacesLine}</Text> : null}

        <View style={[s.panel, g.summary]}>
          <View style={g.summaryCol}>
            <Text style={s.label}>Received from</Text>
            <Text style={s.strong}>{view.receivedFrom}</Text>
            <Text style={s.muted}>{view.receivedLine}</Text>
          </View>
          <View style={g.summaryCol}>
            <Text style={s.label}>Amount</Text>
            <Text style={[g.amount, s.totalAmount]}>{view.amount}</Text>
          </View>
        </View>

        <View style={{ marginTop: 14 }}>
          <Text style={s.label}>For</Text>
          <Text>{view.forLine}</Text>
        </View>

        {view.rows.length > 0 ? (
          <View style={s.table}>
            <View style={s.thead} fixed>
              <Text style={g.cInvoice}>Invoice</Text>
              <Text style={g.cAmount}>Amount</Text>
            </View>
            {view.rows.map((r, i) => (
              <View key={r.label} style={rowStyle(s, i)} wrap={false}>
                <View style={g.cInvoice}>
                  <Text style={s.strong}>{r.label}</Text>
                  <Text style={s.small}>{r.notes.join(" · ")}</Text>
                </View>
                <Text style={g.cAmount}>{r.value}</Text>
              </View>
            ))}
          </View>
        ) : null}
        {view.creditLine ? <Text style={s.note}>{view.creditLine}</Text> : null}
        {view.unallocatedLine ? <Text style={s.note}>{view.unallocatedLine}</Text> : null}

        <View style={{ marginTop: 18 }}>
          <Text style={s.label}>Method</Text>
          <Text>{view.method}</Text>
        </View>

        <DocFooter
          s={s}
          left={`${view.supplierName} · made with Metalira Ops on ${formatDate(options.madeOn)}`}
        />
      </Page>
    </Document>
  );
}

/** Renders one receipt's PDF. */
export async function renderReceiptPdf(
  input: ReceiptDocumentInput,
  options: ReceiptPdfOptions,
): Promise<Uint8Array> {
  registerPdfFonts();
  const view = receiptDocumentView(input);
  const buffer = await renderToBuffer(<ReceiptDocument view={view} options={options} />);
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}
