import "server-only";

import {
  Document,
  Page,
  StyleSheet,
  Text,
  View,
  renderToBuffer,
  type Styles,
} from "@react-pdf/renderer";

import { formatDate } from "@/lib/dates";
import {
  invoiceDocumentView,
  type InvoiceDocumentInput,
  type InvoiceDocumentView,
} from "@/lib/billing/invoice-document";
import type { DocumentStyle } from "@/lib/pdf-theme";
import { registerPdfFonts } from "@/server/pdf/fonts";
import {
  DocFooter,
  DocHeader,
  TopStrip,
  TotalRows,
  resolveTheme,
  rowStyle,
} from "@/server/pdf/theme";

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
 *
 * Slice PDF.1: drawn in the company's PDF style and colours (src/server/pdf/theme.tsx); the words,
 * figures and their order are the same in every style.
 */

type Style = Styles[string];

/** Geometry this document keeps in every style (the look comes from src/server/pdf/theme.tsx). */
const g = StyleSheet.create({
  // The description gets the room: Rate prints its unit ("/ shift") under the figure, so the
  // golden invoice's descriptions fit on one line in every style.
  cDesc: { flex: 1, paddingRight: 6 },
  cQty: { width: 34, textAlign: "right", paddingHorizontal: 3 },
  cRate: { width: 74, alignItems: "flex-end", paddingHorizontal: 3 },
  cRateText: { textAlign: "right" },
  rateUnit: { fontSize: 8.5, textAlign: "right" },
  cAmount: { width: 78, textAlign: "right", paddingLeft: 3 },
  pay: { marginTop: 18, flexDirection: "row", gap: 16 },
  payCol: { flex: 1 },
  account: { fontSize: 13, lineHeight: 1.3, fontWeight: 700, marginTop: 2, letterSpacing: 0.5 },
});

/**
 * "₦12,500.00 / shift" as the figure with "/ shift" under it (same words, same order); a rate
 * without a unit prints as it is.
 */
function RateCell({ rate, unitStyle }: { rate: string; unitStyle: Style[] }) {
  const at = rate.indexOf(" / ");
  if (at < 0) return <Text style={[g.cRate, g.cRateText]}>{rate}</Text>;
  return (
    <View style={g.cRate}>
      <Text style={g.cRateText}>{rate.slice(0, at)}</Text>
      <Text style={unitStyle}>{rate.slice(at + 1)}</Text>
    </View>
  );
}

export interface InvoicePdfOptions {
  /** The company's logo as PNG bytes (an SVG logo is left out: the name stands alone). */
  logoPng?: Uint8Array | null;
  /** When the PDF is made, for the footer. */
  madeOn: string;
  /**
   * The company's PDF style and colours in force when the invoice was posted (slice PDF.1;
   * src/server/pdf/document-style.ts). Left out: Classic with the default colours.
   */
  documentStyle?: DocumentStyle | null;
}

export function InvoiceDocument({
  view,
  options,
}: {
  view: InvoiceDocumentView;
  options: InvoicePdfOptions;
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
          lines={[{ text: view.numberLine }, { text: view.dueLine, tone: "muted" }]}
          titleWidth={170}
        />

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
            <Text style={g.cDesc}>Description</Text>
            <Text style={g.cQty}>Qty</Text>
            <Text style={[g.cRate, g.cRateText]}>Rate</Text>
            <Text style={g.cAmount}>Amount</Text>
          </View>
          {view.lines.map((l, i) => (
            <View key={i} style={rowStyle(s, i)} wrap={false}>
              <View style={g.cDesc}>
                <Text>{l.description}</Text>
                <Text style={s.small}>{l.source}</Text>
              </View>
              <Text style={g.cQty}>{l.quantity}</Text>
              <RateCell rate={l.rate} unitStyle={[g.rateUnit, s.muted]} />
              <Text style={g.cAmount}>{l.amount}</Text>
            </View>
          ))}
        </View>

        <View wrap={false}>
          <TotalRows s={s} rows={view.totals} />
          {view.vatNote ? <Text style={s.note}>{view.vatNote}</Text> : null}
          {view.paymentBreakdown.length > 0 ? (
            <View style={{ marginTop: 10 }}>
              <Text style={[s.label, { textAlign: "right" }]}>Payment</Text>
              <TotalRows s={s} rows={view.paymentBreakdown} />
            </View>
          ) : null}
          {view.whtNote ? <Text style={s.note}>{view.whtNote}</Text> : null}
          {view.vatProofNote ? <Text style={s.note}>{view.vatProofNote}</Text> : null}
        </View>

        {/* The totals and the payment panel each stay whole, but may sit on different pages. */}
        <View wrap={false}>
          <View style={[s.panel, g.pay]}>
            <View style={g.payCol}>
              <Text style={s.label}>Pay by bank transfer</Text>
              {view.bankWithheld ? (
                <Text style={s.strong}>{view.bankTrustLine}</Text>
              ) : (
                <>
                  <Text style={s.strong}>{view.bankName}</Text>
                  <Text style={g.account}>{view.accountNumber}</Text>
                  <Text style={s.muted}>{view.accountName}</Text>
                </>
              )}
            </View>
            <View style={g.payCol}>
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

        <DocFooter
          s={s}
          left={`${view.supplierName} · made with Metalira Ops on ${formatDate(options.madeOn)}`}
        />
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
