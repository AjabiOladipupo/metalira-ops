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
 * - "Method: Bank transfer to GTBank ••••4410": the account is masked (decision 17). A receipt
 *   never prints the full account number, so nothing here is decrypted.
 *
 * Money stays in kobo (bigint) until formatNaira at the edge.
 */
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
  bankName: string;
  /** The account's last 4 digits only. */
  accountLast4: string;
  lines: ReceiptDocumentLine[];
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
}

const money = (k: Kobo) => formatNaira(k);

/** "Paid in full" or "₦249,350.00 still due". */
function standing(l: ReceiptDocumentLine): string {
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

/** One invoice's sentence: "For INV-0412, paid in full" or "Part payment of INV-0413; …". */
export function receiptLineSentence(l: ReceiptDocumentLine): string {
  const extra = withheld(l);
  const tail = extra.length > 0 ? ` (with ${extra.join(" and ")})` : "";
  return l.outstandingAfterKobo === 0n
    ? `For ${l.invoiceNumber}, paid in full${tail}`
    : `Part payment of ${l.invoiceNumber}${tail}; ${money(l.outstandingAfterKobo)} still due`;
}

/** What the receipt paid, in one line: each invoice, then credit kept. */
export function receiptForLine(
  doc: Pick<ReceiptDocumentInput, "lines" | "creditKeptKobo">,
): string {
  const parts = doc.lines.map(receiptLineSentence);
  if (doc.creditKeptKobo > 0n) {
    parts.push(
      parts.length > 0
        ? `${money(doc.creditKeptKobo)} kept as credit`
        : `Kept as credit: ${money(doc.creditKeptKobo)}`,
    );
  }
  return parts.length > 0 ? parts.join(". ") : "Not yet allocated to an invoice";
}

/** "Bank transfer to GTBank ••••4410". */
export function receiptMethod(bankName: string, last4: string): string {
  return `Bank transfer to ${bankName} ${maskAccount(last4)}`;
}

export function receiptDocumentView(doc: ReceiptDocumentInput): ReceiptDocumentView {
  const supplierIds = [
    doc.supplier.rcNumber ? `RC ${doc.supplier.rcNumber}` : null,
    doc.supplier.tin ? `TIN ${doc.supplier.tin}` : null,
  ]
    .filter((v): v is string => v !== null)
    .join(" · ");
  const unallocated = doc.amountKobo - doc.allocatedKobo - doc.creditKeptKobo;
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
    receivedLine: `Received ${formatDate(doc.valueDate)}`,
    method: receiptMethod(doc.bankName, doc.accountLast4),
    forLine: receiptForLine(doc),
    rows: doc.lines.map((l) => ({
      label: l.invoiceNumber,
      value: money(l.amountKobo),
      notes: [...withheld(l), standing(l)],
    })),
    creditLine:
      doc.creditKeptKobo > 0n
        ? `${money(doc.creditKeptKobo)} kept as credit for your next invoice.`
        : null,
    unallocatedLine:
      unallocated > 0n ? `${money(unallocated)} received but not yet allocated.` : null,
  };
}

/** The PDF's file name: "RCT-0001.pdf". */
export function receiptFileName(number: string): string {
  return `${number.replace(/[^A-Za-z0-9-]/g, "")}.pdf`;
}
