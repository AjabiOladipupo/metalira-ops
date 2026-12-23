/**
 * What a receipt prints (slice 6.6; docs/PHASE_6.md decision 17 and the Simulate board's receipt:
 * "Receipt RCT-…", Received from, Amount, "For INV-0412, paid in full", Method). Pure: the PDF
 * (src/server/business/collections/receipt-pdf.tsx), the receipt email and the screens read their
 * words and figures from here, so they never disagree.
 *
 * - One receipt per payment: the amount received, the date it reached the company's account (the
 *   statement's value date), and what it paid: each invoice with the cash, the WHT the client
 *   deducted and the VAT it withheld, and whether the invoice is paid in full or what is still
 *   due ("Part payment of INV-0413; ₦249,350.00 still due"); money kept as the client's credit;
 *   money not yet allocated.
 * - Slice 13.8: cash entered by hand says "Cash" and the day it was received, and names no bank; a
 *   cheque says "Cheque paid into GTBank ••••4410".
 * - "Method: Bank transfer to GTBank ••••4410": the account is masked (decision 17). A receipt
 *   never prints the full account number, so nothing here is decrypted.
 *
 * Money stays in kobo (bigint) until formatNaira at the edge.
 */
import type { HandMethod } from "@/lib/billing/hand-payments";
import { formatDate } from "@/lib/dates";
import { maskAccount } from "@/lib/mask";
import { formatNaira, type Kobo } from "@/lib/money";

export interface ReceiptDocumentLine {
  invoiceNumber: string;
  amountKobo: Kobo;
  whtKobo: Kobo;
  vatWithheldKobo: Kobo;
  /** What the invoice still owed once this payment was allocated. */
  outstandingAfterKobo: Kobo;
}

export interface ReceiptDocumentInput {
  number: string;
  /** The day the receipt was issued (the company's date). */
  issuedOn: string;
  /** The statement's value date: when the money reached the account. */
  valueDate: string;
  amountKobo: Kobo;
  allocatedKobo: Kobo;
  creditKeptKobo: Kobo;
  supplier: {
    legalName: string;
    tradingName: string | null;
    rcNumber: string | null;
    tin: string | null;
    address: string | null;
  };
  receivedFrom: string;
  /** Slice 13.8: how the money came. A bank transfer when left out. */
  method?: HandMethod;
  /** Null for cash. */
  bankName: string | null;
  /** The account's last 4 digits only; null for cash. */
  accountLast4: string | null;
  lines: ReceiptDocumentLine[];
  /**
   * Slice 6.10: the number of the receipt this one replaces (allocating the payment again, or a
   * reversal). A replacement's balances are as on its issue date, which can include other
   * payments since, so it words them as "as at" that date rather than "paid in full" by this one.
   */
  replacesNumber?: string | null;
  /** Slice 6.10: the day the receipt was cancelled, when it was. Its copy is marked Cancelled. */
  cancelledOn?: string | null;
}

export interface ReceiptDocumentRow {
  label: string;
  value: string;
  /** "Paid in full", "₦249,350.00 still due", "₦7,920.00 WHT deducted". */
  notes: string[];
}

export interface ReceiptDocumentView {
  title: string;
  numberLine: string;
  supplierName: string;
  supplierTradingName: string | null;
  supplierIds: string;
  supplierAddress: string | null;
  receivedFrom: string;
  amount: string;
  receivedLine: string;
  method: string;
  /** "For INV-0412, paid in full"; "Part payment of INV-0413; ₦249,350.00 still due". */
  forLine: string;
  /** One row per invoice paid. */
  rows: ReceiptDocumentRow[];
  /** "₦50,000.00 kept as credit for your next invoice." or null. */
  creditLine: string | null;
  /** "₦10,000.00 received but not yet allocated." or null. */
  unallocatedLine: string | null;
  /** "Replaces RCT-0001, which is cancelled." or null (slice 6.10). */
  replacesLine: string | null;
  /** "Cancelled on 3 Dec 2026. This receipt no longer stands." or null (slice 6.10). */
  cancelledLine: string | null;
}

const money = (k: Kobo) => formatNaira(k);

/**
 * "Paid in full" or "₦249,350.00 still due". On a replacement receipt (`asOf` set) the balance is
 * the invoice's on that day, whoever paid it: "Invoice balance on 3 Dec 2026: nil".
 */
function standing(l: ReceiptDocumentLine, asOf: string | null): string {
  if (asOf !== null) {
    return l.outstandingAfterKobo === 0n
      ? `Invoice balance on ${formatDate(asOf)}: nil`
      : `Invoice balance on ${formatDate(asOf)}: ${money(l.outstandingAfterKobo)}`;
  }
  return l.outstandingAfterKobo === 0n
    ? "Paid in full"
    : `${money(l.outstandingAfterKobo)} still due`;
}

function withheld(l: ReceiptDocumentLine): string[] {
  return [
    l.whtKobo > 0n ? `${money(l.whtKobo)} WHT deducted` : null,
    l.vatWithheldKobo > 0n ? `${money(l.vatWithheldKobo)} VAT withheld` : null,
  ].filter((v): v is string => v !== null);
}

/**
 * One invoice's sentence: "For INV-0412, paid in full" or "Part payment of INV-0413; …". On a
 * replacement receipt (`asOf`, slice 6.10): "Towards INV-0412; invoice balance on 3 Dec 2026: nil".
 */
export function receiptLineSentence(l: ReceiptDocumentLine, asOf: string | null = null): string {
  const extra = withheld(l);
  const tail = extra.length > 0 ? ` (with ${extra.join(" and ")})` : "";
  if (asOf !== null) {
    return `Towards ${l.invoiceNumber}${tail}; ${standing(l, asOf).replace(/^Invoice/, "invoice")}`;
  }
  return l.outstandingAfterKobo === 0n
    ? `For ${l.invoiceNumber}, paid in full${tail}`
    : `Part payment of ${l.invoiceNumber}${tail}; ${money(l.outstandingAfterKobo)} still due`;
}

/** What the receipt paid, in one line: each invoice, then credit kept. */
export function receiptForLine(
  doc: Pick<ReceiptDocumentInput, "lines" | "creditKeptKobo"> &
    Partial<Pick<ReceiptDocumentInput, "replacesNumber" | "issuedOn">>,
): string {
  const asOf = doc.replacesNumber && doc.issuedOn ? doc.issuedOn : null;
  const parts = doc.lines.map((l) => receiptLineSentence(l, asOf));
  if (doc.creditKeptKobo > 0n) {
    parts.push(
      parts.length > 0
        ? `${money(doc.creditKeptKobo)} kept as credit`
        : `Kept as credit: ${money(doc.creditKeptKobo)}`,
    );
  }
  return parts.length > 0 ? parts.join(". ") : "Not yet allocated to an invoice";
}

/** "Bank transfer to GTBank ••••4410", "Cheque paid into GTBank ••••4410" or "Cash". */
export function receiptMethod(
  bankName: string | null,
  last4: string | null,
  method: HandMethod = "transfer",
): string {
  if (method === "cash" || bankName === null || last4 === null) return "Cash";
  const account = `${bankName} ${maskAccount(last4)}`;
  return method === "cheque" ? `Cheque paid into ${account}` : `Bank transfer to ${account}`;
}

export function receiptDocumentView(doc: ReceiptDocumentInput): ReceiptDocumentView {
  const supplierIds = [
    doc.supplier.rcNumber ? `RC ${doc.supplier.rcNumber}` : null,
    doc.supplier.tin ? `TIN ${doc.supplier.tin}` : null,
  ]
    .filter((v): v is string => v !== null)
    .join(" · ");
  const unallocated = doc.amountKobo - doc.allocatedKobo - doc.creditKeptKobo;
  const asOf = doc.replacesNumber ? doc.issuedOn : null;
  return {
    title: "Receipt",
    numberLine: `${doc.number} · ${formatDate(doc.issuedOn)}`,
    supplierName: doc.supplier.legalName,
    supplierTradingName:
      doc.supplier.tradingName && doc.supplier.tradingName !== doc.supplier.legalName
        ? doc.supplier.tradingName
        : null,
    supplierIds,
    supplierAddress: doc.supplier.address,
    receivedFrom: doc.receivedFrom,
    amount: money(doc.amountKobo),
    receivedLine: `Received ${doc.method === "cash" ? "in cash on " : ""}${formatDate(doc.valueDate)}`,
    method: receiptMethod(doc.bankName, doc.accountLast4, doc.method),
    forLine: receiptForLine(doc),
    rows: doc.lines.map((l) => ({
      label: l.invoiceNumber,
      value: money(l.amountKobo),
      notes: [...withheld(l), standing(l, asOf)],
    })),
    creditLine:
      doc.creditKeptKobo > 0n
        ? `${money(doc.creditKeptKobo)} kept as credit for your next invoice.`
        : null,
    unallocatedLine:
      unallocated > 0n ? `${money(unallocated)} received but not yet allocated.` : null,
    replacesLine: doc.replacesNumber
      ? `Replaces ${doc.replacesNumber}, which is cancelled. It shows what this payment pays as at ${formatDate(doc.issuedOn)}.`
      : null,
    cancelledLine: doc.cancelledOn
      ? `Cancelled on ${formatDate(doc.cancelledOn)}. This receipt no longer stands.`
      : null,
  };
}

/** The PDF's file name: "RCT-0001.pdf". */
export function receiptFileName(number: string): string {
  return `${number.replace(/[^A-Za-z0-9-]/g, "")}.pdf`;
}
