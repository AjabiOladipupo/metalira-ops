import "server-only";

import { Document, Image, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";

import { formatDate } from "@/lib/dates";
import {
  invoiceDocumentView,
  type InvoiceDocumentInput,
  type InvoiceDocumentView,
} from "@/lib/billing/invoice-document";
import { registerPdfFonts } from "@/server/pdf/fonts";

/**
 * A posted invoice as a PDF (slice 6.3), laid out as on the Simulate board: the company (PNG logo,
 * legal name, RC, TIN, address), "Invoice INV-0412 · 31 Oct 2026", "Due 30 Nov 2026", Bill to,
 * Work, the lines with their source, Subtotal, VAT and Total due, the VAT wording, the WHT note or
 * the VAT-withholding breakdown, and "Pay by bank transfer" with the company's full account
 * number and "Use INV-0412 as the transfer narration", with the line on what was checked about the
 * account under it (slice 9.5; the account left out once verification is required and it isn't
 * verified). Words and figures come from
 * src/lib/billing/invoice-document.ts. No illustration (DESIGN_SYSTEM "Illustrations").
 *
 * An SVG logo is left out (as on payslips): the name stands alone. Long client and company names
 * wrap inside their column, and a single word too long for it breaks (src/server/pdf/fonts.ts).
 * The bytes and the account number are never logged.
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
  parties: { flexDirection: "row", gap: 24, marginTop: 20 },
  party: { flex: 1 },
  label: {
    fontSize: 8,
    fontWeight: 600,
    letterSpacing: 0.6,
    textTransform: "uppercase",
    color: MUTED,
    marginBottom: 3,
  },
  strong: { fontWeight: 600 },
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
  cDesc: { flex: 1, paddingRight: 8 },
  cQty: { width: 70, textAlign: "right", paddingHorizontal: 4 },
  cRate: { width: 80, textAlign: "right", paddingHorizontal: 4 },
  cAmount: { width: 90, textAlign: "right", paddingLeft: 4 },
  totals: { marginTop: 14, marginLeft: "auto", width: 260 },
  totalRow: { flexDirection: "row", justifyContent: "space-between", gap: 12, paddingVertical: 3 },
  totalLabel: { flexGrow: 1, flexShrink: 1 },
  totalValue: { flexShrink: 0, textAlign: "right" },
  totalStrong: {
    borderTopWidth: 1,
    borderTopColor: LINE,
    marginTop: 3,
    paddingTop: 6,
    fontWeight: 700,
    fontSize: 11,
    lineHeight: 1.3,
  },
  note: { marginTop: 8, fontSize: 9, color: MUTED },
  pay: {
    marginTop: 18,
    padding: 14,
    borderRadius: 8,
    backgroundColor: SURFACE,
    flexDirection: "row",
    gap: 16,
  },
  payCol: { flex: 1 },
  account: { fontSize: 13, lineHeight: 1.3, fontWeight: 700, marginTop: 2, letterSpacing: 0.5 },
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

function Totals({ rows }: { rows: InvoiceDocumentView["totals"] }) {
  return (
    <View style={s.totals}>
      {rows.map((r) => (
        <View key={r.label} style={r.strong ? [s.totalRow, s.totalStrong] : s.totalRow}>
          <Text style={s.totalLabel}>{r.label}</Text>
          <Text style={s.totalValue}>{r.value}</Text>
        </View>
      ))}
    </View>
  );
}

export interface InvoicePdfOptions {
  /** The company's logo as PNG bytes (an SVG logo is left out: the name stands alone). */
  logoPng?: Uint8Array | null;
  /** When the PDF is made, for the footer. */
  madeOn: string;
}

export function InvoiceDocument({
  view,
  options,
}: {
  view: InvoiceDocumentView;
  options: InvoicePdfOptions;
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
            <Text style={s.muted}>{view.dueLine}</Text>
          </View>
        </View>

        <View style={s.parties}>
          <View style={s.party}>
            <Text style={s.label}>Bill to</Text>
            <Text style={s.strong}>{view.billToName}</Text>
            {view.billToAddress ? <Text style={s.muted}>{view.billToAddress}</Text> : null}
            {view.billToTin ? <Text style={s.muted}>TIN {view.billToTin}</Text> : null}
          </View>
          <View style={s.party}>
            <Text style={s.label}>Work</Text>
            <Text>{view.workName}</Text>
            <Text style={s.muted}>{view.workPeriod}</Text>
          </View>
        </View>

        <View style={s.table}>
          <View style={s.thead} fixed>
            <Text style={s.cDesc}>Description</Text>
            <Text style={s.cQty}>Qty</Text>
            <Text style={s.cRate}>Rate</Text>
            <Text style={s.cAmount}>Amount</Text>
          </View>
          {view.lines.map((l, i) => (
            <View key={i} style={s.tr} wrap={false}>
              <View style={s.cDesc}>
                <Text>{l.description}</Text>
                <Text style={s.small}>{l.source}</Text>
              </View>
              <Text style={s.cQty}>{l.quantity}</Text>
              <Text style={s.cRate}>{l.rate}</Text>
              <Text style={s.cAmount}>{l.amount}</Text>
            </View>
          ))}
        </View>

        <View wrap={false}>
          <Totals rows={view.totals} />
          {view.vatNote ? <Text style={s.note}>{view.vatNote}</Text> : null}
          {view.paymentBreakdown.length > 0 ? (
            <View style={{ marginTop: 10 }}>
              <Text style={[s.label, { textAlign: "right" }]}>Payment</Text>
              <Totals rows={view.paymentBreakdown} />
            </View>
          ) : null}
          {view.whtNote ? <Text style={s.note}>{view.whtNote}</Text> : null}
          {view.vatProofNote ? <Text style={s.note}>{view.vatProofNote}</Text> : null}

          <View style={s.pay}>
            <View style={s.payCol}>
              <Text style={s.label}>Pay by bank transfer</Text>
              {view.bankWithheld ? (
                <Text style={s.strong}>{view.bankTrustLine}</Text>
              ) : (
                <>
                  <Text style={s.strong}>{view.bankName}</Text>
                  <Text style={s.account}>{view.accountNumber}</Text>
                  <Text style={s.muted}>{view.accountName}</Text>
                </>
              )}
            </View>
            <View style={s.payCol}>
              <Text style={s.label}>Narration</Text>
              <Text style={s.strong}>{view.narration}</Text>
              <Text style={s.muted}>{view.dueLine}</Text>
            </View>
          </View>
          {/* Slice 9.5: what was checked about the account. */}
          {view.bankWithheld ? null : (
            <Text style={[s.small, { marginTop: 6 }]}>{view.bankTrustLine}</Text>
          )}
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

/**
 * Renders one invoice's PDF. The account number lives only in `input` and the returned bytes;
 * the caller drops both once stored and sent.
 */
export async function renderInvoicePdf(
  input: InvoiceDocumentInput,
  options: InvoicePdfOptions,
): Promise<Uint8Array> {
  registerPdfFonts();
  const view = invoiceDocumentView(input);
  const buffer = await renderToBuffer(<InvoiceDocument view={view} options={options} />);
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}
