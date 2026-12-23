import "server-only";

import { Document, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import type { SupabaseClient } from "@supabase/supabase-js";

import { formatDate, formatDateTime } from "@/lib/dates";
import { formatNaira, toKobo, type Kobo } from "@/lib/money";
import { formatVatRate } from "@/lib/billing/vat";
import { periodLabel } from "@/lib/subscriptions/periods";
import { registerPdfFonts } from "@/server/pdf/fonts";
import { FOOTER_TOP } from "@/server/pdf/theme";
import type { Database } from "@/types/db";

import { METALIRA_LEGAL_NAME } from "./subscription-config";

/**
 * Metalira's own subscription invoice as a PDF (slice 9.4): Metalira is the seller (its legal
 * name and TIN, or a placeholder until METALIRA_TIN is set), the customer company the buyer. The
 * lines, discount, VAT (only while Metalira is VAT registered, at the rate printed) and total are
 * exactly the stored ones (rule 5: posted, never recomputed). When paid, the receipt number, date
 * and method are printed under the total. Made on click from the rows the person reads under RLS;
 * never stored, never emailed.
 */

const FG = "#0A0A0A";
const MUTED = "#52525B";
const LINE = "#E4E4E7";
const SURFACE = "#F4F4F5";

const s = StyleSheet.create({
  page: { fontFamily: "Inter", fontSize: 10, color: FG, padding: 40, lineHeight: 1.4 },
  header: { flexDirection: "row", justifyContent: "space-between", gap: 16 },
  title: { fontSize: 22, lineHeight: 1.2, fontWeight: 700 },
  muted: { color: MUTED },
  label: {
    fontSize: 8,
    fontWeight: 600,
    letterSpacing: 0.6,
    textTransform: "uppercase",
    color: MUTED,
    marginBottom: 3,
  },
  parties: { flexDirection: "row", gap: 16, marginTop: 20 },
  party: { flex: 1 },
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
  cQty: { width: 50, textAlign: "right" },
  cAmt: { width: 100, textAlign: "right" },
  totals: { marginTop: 12, marginLeft: "auto", width: 240 },
  totalRow: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 2 },
  grand: {
    fontSize: 13,
    lineHeight: 1.3,
    fontWeight: 700,
    borderTopWidth: 1,
    borderTopColor: FG,
    marginTop: 4,
    paddingTop: 4,
  },
  box: { marginTop: 18, padding: 12, borderRadius: 8, backgroundColor: SURFACE },
  sandbox: {
    marginTop: 12,
    padding: 10,
    borderWidth: 2,
    borderColor: FG,
    borderRadius: 8,
    fontWeight: 700,
  },
  // Slice PDF.1: anchored from the top; react-pdf dropped a footer placed with `bottom` inside the
  // page padding. Metalira's own invoice always keeps the Metalira look (never a company's style).
  footer: { position: "absolute", top: FOOTER_TOP, left: 40, right: 40, fontSize: 8, color: MUTED },
});

export interface SubscriptionInvoiceDoc {
  number: string;
  kind: string;
  issueDate: string;
  dueDate: string;
  periodStart: string;
  periodEnd: string;
  buyerName: string;
  buyerTin: string | null;
  buyerAddress: string | null;
  sellerTin: string | null;
  sellerVatRegistered: boolean;
  lines: { description: string; quantity: number; amountKobo: Kobo }[];
  subtotalKobo: Kobo;
  discountBps: number;
  discountKobo: Kobo;
  netKobo: Kobo;
  vatRateBps: number;
  vatKobo: Kobo;
  totalKobo: Kobo;
  providerEnv: string;
  paid: { receiptNumber: string; paidAt: string; method: string | null } | null;
  /** Review M3: cancelled by a credit note. */
  credited: { number: string; issueDate: string } | null;
}

function methodWord(method: string | null): string {
  if (method === "CARD") return "Card";
  if (method === "ACCOUNT_TRANSFER") return "Bank transfer";
  return "Online payment";
}

export function SubscriptionInvoiceDocument({
  doc,
  madeOn,
}: {
  doc: SubscriptionInvoiceDoc;
  madeOn: string;
}) {
  return (
    <Document
      title={`Invoice ${doc.number}`}
      author={METALIRA_LEGAL_NAME}
      creator="Metalira Ops"
      producer="Metalira Ops"
    >
      <Page size="A4" style={s.page}>
        <View style={s.header}>
          <View>
            <Text style={s.strong}>{METALIRA_LEGAL_NAME}</Text>
            <Text style={s.muted}>Metalira Ops</Text>
            <Text style={s.muted}>TIN: {doc.sellerTin ?? "To be added"}</Text>
            <Text style={s.muted}>
              {doc.sellerVatRegistered ? "VAT registered" : "Not VAT registered"}
            </Text>
          </View>
          <View style={{ alignItems: "flex-end" }}>
            <Text style={s.title}>Invoice</Text>
            <Text>{doc.number}</Text>
            <Text style={s.muted}>Issued {formatDate(doc.issueDate)}</Text>
            <Text style={s.muted}>Due {formatDate(doc.dueDate)}</Text>
          </View>
        </View>

        <View style={s.parties}>
          <View style={s.party}>
            <Text style={s.label}>Billed to</Text>
            <Text style={s.strong}>{doc.buyerName}</Text>
            {doc.buyerAddress ? <Text style={s.muted}>{doc.buyerAddress}</Text> : null}
            {doc.buyerTin ? <Text style={s.muted}>TIN: {doc.buyerTin}</Text> : null}
          </View>
          <View style={s.party}>
            <Text style={s.label}>For</Text>
            <Text>{doc.kind === "lira_pack" ? "Lira questions" : "Metalira Ops subscription"}</Text>
            <Text style={s.muted}>{periodLabel(doc.periodStart, doc.periodEnd)}</Text>
          </View>
        </View>

        <View style={s.table}>
          <View style={s.thead}>
            <Text style={s.cDesc}>Description</Text>
            <Text style={s.cQty}>Qty</Text>
            <Text style={s.cAmt}>Amount</Text>
          </View>
          {doc.lines.map((l, i) => (
            <View key={i} style={s.tr} wrap={false}>
              <Text style={s.cDesc}>{l.description}</Text>
              <Text style={s.cQty}>{l.quantity}</Text>
              <Text style={s.cAmt}>{formatNaira(l.amountKobo)}</Text>
            </View>
          ))}
        </View>

        <View style={s.totals}>
          <View style={s.totalRow}>
            <Text>Subtotal</Text>
            <Text>{formatNaira(doc.subtotalKobo)}</Text>
          </View>
          {doc.discountKobo > 0n ? (
            <View style={s.totalRow}>
              <Text>Discount {formatVatRate(doc.discountBps)}</Text>
              <Text>-{formatNaira(doc.discountKobo)}</Text>
            </View>
          ) : null}
          {doc.sellerVatRegistered ? (
            <View style={s.totalRow}>
              <Text>VAT {formatVatRate(doc.vatRateBps)}</Text>
              <Text>{formatNaira(doc.vatKobo)}</Text>
            </View>
          ) : null}
          <View style={[s.totalRow, s.grand]}>
            <Text>Total</Text>
            <Text>{formatNaira(doc.totalKobo)}</Text>
          </View>
        </View>

        {doc.credited ? (
          <View style={s.box}>
            <Text style={s.strong}>Cancelled by credit note {doc.credited.number}</Text>
            <Text style={s.muted}>
              {formatDate(doc.credited.issueDate)}. Nothing is due on this invoice.
            </Text>
          </View>
        ) : null}
        {doc.paid ? (
          <View style={s.box}>
            <Text style={s.strong}>Paid · Receipt {doc.paid.receiptNumber}</Text>
            <Text style={s.muted}>
              {formatDateTime(doc.paid.paidAt)} · {methodWord(doc.paid.method)}
            </Text>
          </View>
        ) : doc.credited ? null : (
          <View style={s.box}>
            <Text>
              Pay by card or bank transfer on Settings &gt; Your Metalira plan in Metalira Ops.
            </Text>
          </View>
        )}
        {doc.providerEnv === "sandbox" ? (
          <Text style={s.sandbox}>
            Test invoice: payments run in the sandbox. No real money moves.
          </Text>
        ) : null}

        <Text style={s.footer} fixed>
          {METALIRA_LEGAL_NAME} · Invoice {doc.number} · Made {formatDate(madeOn)}
          {doc.sellerVatRegistered ? "" : " · No VAT charged: the seller is not VAT registered."}
        </Text>
      </Page>
    </Document>
  );
}

/** Reads the invoice under the person's own RLS and renders it. Null when they can't read it. */
export async function subscriptionInvoicePdf(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  invoiceId: string,
  today: string,
): Promise<{ bytes: Uint8Array; fileName: string } | null> {
  const { data: inv } = await supabase
    .from("subscription_invoices")
    .select("*")
    .eq("organisation_id", organisationId)
    .eq("id", invoiceId)
    .maybeSingle();
  if (!inv) return null;
  const [{ data: lines }, { data: paid }, { data: credit }] = await Promise.all([
    supabase
      .from("subscription_invoice_lines")
      .select("description, quantity, amount_kobo, line_no")
      .eq("organisation_id", organisationId)
      .eq("invoice_id", invoiceId)
      .order("line_no"),
    supabase
      .from("subscription_payments")
      .select("receipt_number, paid_at, method")
      .eq("organisation_id", organisationId)
      .eq("invoice_id", invoiceId)
      .maybeSingle(),
    supabase
      .from("subscription_credit_notes")
      .select("number, issue_date")
      .eq("organisation_id", organisationId)
      .eq("invoice_id", invoiceId)
      .maybeSingle(),
  ]);
  registerPdfFonts();
  const doc: SubscriptionInvoiceDoc = {
    number: inv.number,
    kind: inv.kind,
    issueDate: inv.issue_date,
    dueDate: inv.due_date,
    periodStart: inv.period_start,
    periodEnd: inv.period_end,
    buyerName: inv.buyer_name,
    buyerTin: inv.buyer_tin,
    buyerAddress: inv.buyer_address,
    // Exactly as posted (rule 5): a TIN set later never changes an invoice already issued.
    sellerTin: inv.seller_tin,
    sellerVatRegistered: inv.seller_vat_registered,
    lines: (lines ?? []).map((l) => ({
      description: l.description,
      quantity: l.quantity,
      amountKobo: toKobo(l.amount_kobo),
    })),
    subtotalKobo: toKobo(inv.subtotal_kobo),
    discountBps: inv.discount_bps,
    discountKobo: toKobo(inv.discount_kobo),
    netKobo: toKobo(inv.net_kobo),
    vatRateBps: inv.vat_rate_bps,
    vatKobo: toKobo(inv.vat_kobo),
    totalKobo: toKobo(inv.total_kobo),
    providerEnv: inv.provider_env,
    paid: paid
      ? { receiptNumber: paid.receipt_number, paidAt: paid.paid_at, method: paid.method }
      : null,
    credited: credit ? { number: credit.number, issueDate: credit.issue_date } : null,
  };
  const bytes = await renderToBuffer(<SubscriptionInvoiceDocument doc={doc} madeOn={today} />);
  return { bytes: new Uint8Array(bytes), fileName: `${inv.number}.pdf` };
}
