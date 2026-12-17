import "server-only";

import { Document, Image, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";

import { formatDate } from "@/lib/dates";
import {
  receiptDocumentView,
  type ReceiptDocumentInput,
  type ReceiptDocumentView,
} from "@/lib/billing/receipt-document";
import { registerPdfFonts } from "@/server/pdf/fonts";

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
 */

const FG = "#0A0A0A";
const MUTED = "#52525B";
const LINE = "#E4E4E7";
const SURFACE = "#F4F4F5";

const s = StyleSheet.create({
  page: {
    fontFamily: "Inter",
    fontSize: 10,
    color: FG,
    paddingTop: 36,
    paddingBottom: 56,
    paddingHorizontal: 40,
    lineHeight: 1.4,
  },
  header: { flexDirection: "row", justifyContent: "space-between", gap: 16 },
  brand: { flexDirection: "row", gap: 10, alignItems: "center", flexShrink: 1, flexGrow: 1 },
  brandText: { flexShrink: 1 },
  logo: { width: 52, height: 52, objectFit: "contain" },
  company: { fontSize: 13, lineHeight: 1.3, fontWeight: 600 },
  muted: { color: MUTED },
  small: { fontSize: 8.5, color: MUTED },
  titleBlock: { alignItems: "flex-end", width: 170, flexShrink: 0 },
  title: { fontSize: 24, lineHeight: 1.2, fontWeight: 700 },
  label: {
    fontSize: 8,
    fontWeight: 600,
    letterSpacing: 0.6,
    textTransform: "uppercase",
    color: MUTED,
    marginBottom: 3,
  },
  strong: { fontWeight: 600 },
  summary: {
    marginTop: 22,
    padding: 14,
    borderRadius: 8,
    backgroundColor: SURFACE,
    flexDirection: "row",
    gap: 16,
  },
  summaryCol: { flex: 1 },
  amount: { fontSize: 18, lineHeight: 1.2, fontWeight: 700, marginTop: 2 },
  table: { marginTop: 20 },
  thead: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderBottomColor: LINE,
    paddingBottom: 5,
    color: MUTED,
    fontSize: 8.5,
  },
  tr: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderBottomColor: SURFACE,
    paddingVertical: 6,
  },
  cInvoice: { flex: 1, paddingRight: 8 },
  cAmount: { width: 110, textAlign: "right", paddingLeft: 4 },
  note: { marginTop: 8, fontSize: 9, color: MUTED },
  // Slice 6.10: a cancelled receipt's copy is marked so it can't pass as one that stands.
  cancelled: {
    marginTop: 18,
    padding: 12,
    borderWidth: 2,
    borderColor: FG,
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
  footer: {
    position: "absolute",
    bottom: 24,
    left: 40,
    right: 40,
    fontSize: 8,
    color: MUTED,
    flexDirection: "row",
    justifyContent: "space-between",
  },
});

export interface ReceiptPdfOptions {
  /** The company's logo as PNG bytes (an SVG logo is left out: the name stands alone). */
  logoPng?: Uint8Array | null;
  /** When the PDF is made, for the footer. */
  madeOn: string;
}

export function ReceiptDocument({
  view,
  options,
}: {
  view: ReceiptDocumentView;
  options: ReceiptPdfOptions;
}) {
  return (
    <Document
      title={view.numberLine}
      author={view.supplierName}
      creator="Metalira Ops"
      producer="Metalira Ops"
    >
      <Page size="A4" style={s.page}>
        <View style={s.header}>
          <View style={s.brand}>
            {options.logoPng ? (
              // eslint-disable-next-line jsx-a11y/alt-text -- a PDF image, not an <img>
              <Image style={s.logo} src={{ data: Buffer.from(options.logoPng), format: "png" }} />
            ) : null}
            <View style={s.brandText}>
              <Text style={s.company}>{view.supplierName}</Text>
              {view.supplierTradingName ? (
                <Text style={s.small}>Trading as {view.supplierTradingName}</Text>
              ) : null}
              {view.supplierIds ? <Text style={s.small}>{view.supplierIds}</Text> : null}
              {view.supplierAddress ? <Text style={s.small}>{view.supplierAddress}</Text> : null}
            </View>
          </View>
          <View style={s.titleBlock}>
            <Text style={s.title}>{view.title}</Text>
            <Text>{view.numberLine}</Text>
          </View>
        </View>

        {view.cancelledLine ? (
          <View style={s.cancelled}>
            <Text style={s.cancelledMark}>Cancelled</Text>
            <Text>{view.cancelledLine}</Text>
          </View>
        ) : null}
        {view.replacesLine ? <Text style={s.note}>{view.replacesLine}</Text> : null}

        <View style={s.summary}>
          <View style={s.summaryCol}>
            <Text style={s.label}>Received from</Text>
            <Text style={s.strong}>{view.receivedFrom}</Text>
            <Text style={s.muted}>{view.receivedLine}</Text>
          </View>
          <View style={s.summaryCol}>
            <Text style={s.label}>Amount</Text>
            <Text style={s.amount}>{view.amount}</Text>
          </View>
        </View>

        <View style={{ marginTop: 14 }}>
          <Text style={s.label}>For</Text>
          <Text>{view.forLine}</Text>
        </View>

        {view.rows.length > 0 ? (
          <View style={s.table}>
            <View style={s.thead} fixed>
              <Text style={s.cInvoice}>Invoice</Text>
              <Text style={s.cAmount}>Amount</Text>
            </View>
            {view.rows.map((r) => (
              <View key={r.label} style={s.tr} wrap={false}>
                <View style={s.cInvoice}>
                  <Text style={s.strong}>{r.label}</Text>
                  <Text style={s.small}>{r.notes.join(" · ")}</Text>
                </View>
                <Text style={s.cAmount}>{r.value}</Text>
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

        <View style={s.footer} fixed>
          <Text>
            {view.supplierName} · made with Metalira Ops on {formatDate(options.madeOn)}
          </Text>
          <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
        </View>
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
