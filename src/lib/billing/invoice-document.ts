/**
 * What a posted invoice prints (slice 6.3; docs/PHASE_6.md "Choices made" on the invoice PDF,
 * decision 19 and the accountant's answers of 1 Dec 2026). Pure: the PDF
 * (src/server/business/invoicing/invoice-pdf.tsx) and the invoice email both read their words and
 * figures from here, so they never disagree.
 *
 * - NTA s.153: the supplier's TIN and RC number, the sequential number, the supply date (the
 *   work period), the client's name, the gross amount, and the VAT rate and amount shown apart.
 * - VAT line: "VAT 7.5%" (standard) or "VAT 0.00%" (zero-rated); none at all for an exempt
 *   supply, a company that isn't VAT registered or a contract with VAT off. The exempt and
 *   zero-rated wording prints with its reference; a contract with VAT off prints "VAT Exempt
 *   Supply" or its recorded reason (AC.1, the accountant's answer 9), and nothing when no reason
 *   is recorded. A company that isn't VAT registered prints the footer kept on the invoice at
 *   posting (AC.2): "VAT Exempt – Small Business (NTA 2025)" while its declaration met the NTA
 *   2025 test, nothing otherwise, and the 1 Dec 2026 footer on invoices posted before AC.2.
 * - A VAT-withholding client is asked for its proof of the VAT withheld: a VAT withholding
 *   schedule or remittance receipt (or the TaxPro-Max VAT credit note) showing the company's TIN,
 *   the invoice number and the VAT amount (AC.1, answer 10).
 * - A client that withholds VAT (MDAs and appointed agents) sees the gross VAT line and a payment
 *   breakdown: "Less: VAT withheld at source", then the WHT it is expected to deduct, then what
 *   to transfer. Any other client that is expected to deduct WHT sees "If you deduct WHT: …".
 * - "Pay by bank transfer": the company's own bank, account name and full account number (the
 *   one place it is printed in full) and "Use INV-0412 as the transfer narration".
 * - Under it, what was checked (slice 9.5, src/lib/bank-verification.ts): "Account name checked
 *   against <company>'s registration documents on <date>…" once the account is verified, the old
 *   "Metalira Ops doesn't check bank details…" before; once verification is required, an
 *   unverified account isn't printed at all ("Bank details not yet verified. Contact <company>…").
 *
 * Money stays in kobo (bigint) until formatNaira at the edge.
 */
import { bankTrustLine, type BankTrust } from "@/lib/bank-verification";
import { formatMinutes, formatPeriod } from "@/lib/billing/pricing";
import {
  formatVatRate,
  printedSmallBusinessFooter,
  vatOffWording,
  vatWording,
  type InvoiceVatTreatment,
  type VatOffBasis,
} from "@/lib/billing/vat";
import { vatProofRequest } from "@/lib/billing/withholding-evidence";
import { formatDate } from "@/lib/dates";
import { formatNaira, type Kobo } from "@/lib/money";

export interface InvoiceDocumentLine {
  description: string;
  sourceSummary: string;
  kind:
    | "work"
    | "overtime"
    | "fixed"
    | "job"
    | "manual"
    | "deposit"
    | "deposit_deduction"
    | "cost"
    | "milestone";
  /** The rate's unit (invoice_lines.unit): the rate prints per this unit. */
  unit:
    | "shift"
    | "hour"
    | "visit"
    | "month"
    | "job"
    | "overtime_hour"
    | "manual"
    | "deposit"
    | "deposit_deduction"
    | "cost"
    | "milestone";
  quantity: string;
  unitRateKobo: Kobo;
  amountKobo: Kobo;
  vatable: boolean;
  disbursement: boolean;
  manualReason: string | null;
  /** FP.5: a deposit deduction's VAT share (zero or negative); left out on other lines. */
  deductionVatKobo?: Kobo;
}

/** The company's own collection account, decrypted on the server for this document only. */
export interface InvoiceBankDetails {
  bankName: string;
  accountName: string;
  /** The full account number. Never logged, never in audit_log. */
  accountNumber: string;
}

export interface InvoiceDocumentInput {
  number: string;
  issueDate: string;
  dueDate: string;
  termsDays: number;
  periodFrom: string;
  periodTo: string;
  supplier: {
    legalName: string;
    tradingName: string | null;
    rcNumber: string | null;
    tin: string | null;
    address: string | null;
  };
  billTo: { legalName: string; address: string | null; tin: string | null };
  contract: { reference: string; name: string };
  lines: InvoiceDocumentLine[];
  vatTreatment: InvoiceVatTreatment;
  vatRateBps: number;
  vatReference: string | null;
  /** Why a not_charged invoice charges no VAT (AC.1), as copied from the contract at posting. */
  vatOffBasis?: VatOffBasis | null;
  vatOffNote?: string | null;
  /**
   * A not_registered invoice's footer as kept at posting (AC.2, `invoices.small_business_footer`):
   * "" prints nothing; null or left out means posted before AC.2 (the 1 Dec 2026 footer).
   */
  smallBusinessFooter?: string | null;
  subtotalKobo: Kobo;
  vatKobo: Kobo;
  totalKobo: Kobo;
  expectedWhtKobo: Kobo;
  expectedVatWithheldKobo: Kobo;
  clientDeductsWht: "expected" | "not_deducted";
  clientWithholdsVat: boolean;
  bank: InvoiceBankDetails;
  /**
   * Slice 9.5: whether the account was verified when the posting read it. Left out: unverified
   * (the account prints with the old disclaimer), as on every invoice before 9.5.
   */
  bankTrust?: BankTrust;
  /**
   * FP.5: a deposit invoice (answers 7 and 8): the date of payment when the deposit was received
   * by transfer before the invoice (the bank's value date), else null. Left out on others.
   */
  deposit?: { paidOn: string | null } | null;
}

export interface InvoiceDocumentRow {
  label: string;
  value: string;
  strong?: boolean;
}

export interface InvoiceDocumentView {
  title: string;
  numberLine: string;
  dueLine: string;
  supplierName: string;
  /** The trading name when it differs from the legal name. */
  supplierTradingName: string | null;
  /** "RC 1234567 · TIN 12345678-0001". */
  supplierIds: string;
  supplierAddress: string | null;
  billToName: string;
  billToAddress: string | null;
  billToTin: string | null;
  workName: string;
  workPeriod: string;
  lines: {
    description: string;
    source: string;
    quantity: string;
    rate: string;
    amount: string;
  }[];
  /** Subtotal, the VAT line when there is one, and Total due (strong). */
  totals: InvoiceDocumentRow[];
  /** The exempt, zero-rated, small-business or VAT-not-charged wording, or null. */
  vatNote: string | null;
  /** For a VAT-withholding client: what it withholds and what it transfers. Else empty. */
  paymentBreakdown: InvoiceDocumentRow[];
  /** "If you deduct WHT: ₦11,950.00; please send the credit note." or "WHT not expected." */
  whtNote: string | null;
  /** For a VAT-withholding client: the proof of VAT withheld it is asked to send (AC.1). */
  vatProofNote: string | null;
  /** Empty when the account is withheld (slice 9.5). */
  bankName: string;
  accountName: string;
  accountNumber: string;
  /** Slice 9.5: the account isn't printed until the company verifies it. */
  bankWithheld: boolean;
  /** Slice 9.5: what was checked, printed under the account (or in its place when withheld). */
  bankTrustLine: string;
  narration: string;
  /** The amount the client transfers when it pays as invoiced (after VAT withheld and WHT). */
  amountToPayKobo: Kobo;
}

const money = (k: Kobo) => formatNaira(k);

/** "VAT 7.5%", "VAT 0.00%", or null when the invoice prints no VAT line. */
export function invoiceVatRowLabel(treatment: InvoiceVatTreatment, bps: number): string | null {
  if (treatment === "standard") return `VAT ${formatVatRate(bps)}`;
  if (treatment === "zero_rated") return "VAT 0.00%";
  return null;
}

/** The transfer narration line, printed on the PDF and in the email. */
export function narrationLine(number: string): string {
  return `Use ${number} as the transfer narration`;
}

/** "Due 30 Nov 2026" or "Due on receipt". */
export function dueLine(dueDate: string, termsDays: number): string {
  return termsDays === 0 ? "Due on receipt" : `Due ${formatDate(dueDate)}`;
}

const RATE_UNIT: Partial<Record<InvoiceDocumentLine["unit"], string>> = {
  shift: "shift",
  hour: "h",
  overtime_hour: "h",
  visit: "visit",
  month: "month",
  job: "job",
};

/**
 * The quantity as the client reads it against a per-unit rate: hourly lines in hours ("24 h",
 * "12 h 30 min") so Qty x Rate reads as the amount; others as stored.
 */
export function printedQuantity(l: Pick<InvoiceDocumentLine, "unit" | "quantity">): string {
  if (l.unit === "hour" || l.unit === "overtime_hour") {
    const minutes = /^([\d,]+) min$/.exec(l.quantity.trim())?.[1];
    if (minutes) return formatMinutes(Number(minutes.replace(/,/g, "")));
  }
  return l.quantity;
}

/** "₦1,875.00 / h", "₦12,500.00 / shift"; a manual line's rate as it is. */
export function printedRate(l: Pick<InvoiceDocumentLine, "unit" | "unitRateKobo">): string {
  const per = RATE_UNIT[l.unit];
  return per ? `${money(l.unitRateKobo)} / ${per}` : money(l.unitRateKobo);
}

/** A line's source note, as the invoice screen shows it. */
function lineSource(l: InvoiceDocumentLine): string {
  if (l.kind === "deposit") return "Advance deposit, VAT charged now";
  if (l.kind === "deposit_deduction") {
    const vat = -(l.deductionVatKobo ?? 0n);
    return vat > 0n ? `${l.sourceSummary}, with ${money(vat)} VAT` : l.sourceSummary;
  }
  if (l.kind === "manual") {
    const base = l.disbursement ? "Disbursement at cost, no VAT" : "Added by hand";
    return l.manualReason ? `${base}: ${l.manualReason}` : base;
  }
  return l.sourceSummary;
}

/** Account numbers print in groups of 4, 3 and 3 (NUBAN): "0123 456 789". */
export function formatAccountNumber(accountNumber: string): string {
  const d = accountNumber.replace(/\D/g, "");
  if (d.length !== 10) return d;
  return `${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7)}`;
}

/**
 * FP.5 (answer 4): a final invoice that deducts deposits shows the gross contract sum, each
 * deposit already invoiced with its VAT, and the net balance subject to new VAT. Empty when the
 * invoice deducts none.
 */
export function finalInvoiceRows(
  lines: readonly InvoiceDocumentLine[],
  vatShown: boolean,
): InvoiceDocumentRow[] {
  const deductions = lines.filter((l) => l.kind === "deposit_deduction");
  if (deductions.length === 0) return [];
  let gross = 0n;
  let net = 0n;
  for (const l of lines) {
    net += l.amountKobo;
    if (l.kind !== "deposit_deduction") gross += l.amountKobo;
  }
  const rows: InvoiceDocumentRow[] = [{ label: "Gross contract sum", value: money(gross) }];
  for (const d of deductions) {
    const vat = -(d.deductionVatKobo ?? 0n);
    rows.push({
      // Review L6: no "(VAT ₦0.00 already invoiced)" when the share is nothing.
      label:
        vatShown && vat !== 0n
          ? `${d.description} (VAT ${money(vat)} already invoiced)`
          : d.description,
      value: `−${money(-d.amountKobo)}`,
    });
  }
  rows.push({ label: "Net balance", value: money(net) });
  return rows;
}

/** FP.5 (answers 7 and 8): a deposit invoice's date line. */
export function depositDateLine(doc: Pick<InvoiceDocumentInput, "deposit" | "periodFrom">) {
  if (!doc.deposit) return null;
  return doc.deposit.paidOn
    ? `Advance deposit · date of payment ${formatDate(doc.deposit.paidOn)}`
    : `Advance deposit · billed ${formatDate(doc.periodFrom)}`;
}

export function invoiceDocumentView(doc: InvoiceDocumentInput): InvoiceDocumentView {
  const vatLabel = invoiceVatRowLabel(doc.vatTreatment, doc.vatRateBps);
  const finalRows = finalInvoiceRows(doc.lines, vatLabel !== null);
  // A final invoice's own subtotal is the balance (its row above); otherwise "Subtotal".
  const totals: InvoiceDocumentRow[] =
    finalRows.length > 0 ? finalRows : [{ label: "Subtotal", value: money(doc.subtotalKobo) }];
  if (vatLabel) totals.push({ label: vatLabel, value: money(doc.vatKobo) });
  totals.push({ label: "Total due", value: money(doc.totalKobo), strong: true });

  const wording = vatWording(doc.vatTreatment);
  // A contract with VAT switched off (not_charged) prints its recorded reason (AC.1); none
  // recorded prints nothing, and the draft warns before posting.
  const vatNote = wording
    ? `${wording}${doc.vatReference ? ` Reference ${doc.vatReference}.` : ""}`
    : doc.vatTreatment === "not_charged"
      ? vatOffWording(doc.vatOffBasis ?? null, doc.vatOffNote ?? null)
      : doc.vatTreatment === "not_registered"
        ? printedSmallBusinessFooter(doc.smallBusinessFooter ?? null)
        : null;

  const whtExpected = doc.clientDeductsWht === "expected" && doc.expectedWhtKobo > 0n;
  const vatWithheld = doc.clientWithholdsVat ? doc.expectedVatWithheldKobo : 0n;
  const paymentBreakdown: InvoiceDocumentRow[] = [];
  let amountToPayKobo = doc.totalKobo;
  if (vatWithheld > 0n) {
    amountToPayKobo -= vatWithheld;
    paymentBreakdown.push({ label: "Total due", value: money(doc.totalKobo) });
    paymentBreakdown.push({
      label: "Less: VAT withheld at source",
      value: `−${money(vatWithheld)}`,
    });
    if (whtExpected) {
      amountToPayKobo -= doc.expectedWhtKobo;
      paymentBreakdown.push({
        label: "Less: WHT deducted at source",
        value: `−${money(doc.expectedWhtKobo)}`,
      });
    }
    paymentBreakdown.push({ label: "To transfer", value: money(amountToPayKobo), strong: true });
  }
  const whtNote = whtExpected
    ? vatWithheld > 0n
      ? "Please send the WHT credit note for the WHT deducted."
      : `If you deduct WHT: ${money(doc.expectedWhtKobo)}; please send the credit note.`
    : doc.clientDeductsWht === "not_deducted"
      ? "WHT not expected."
      : null;

  const trust: BankTrust = doc.bankTrust ?? { kind: "unverified" };
  const withheld = trust.kind === "withheld";

  const supplierIds = [
    doc.supplier.rcNumber ? `RC ${doc.supplier.rcNumber}` : null,
    doc.supplier.tin ? `TIN ${doc.supplier.tin}` : null,
  ]
    .filter((v): v is string => v !== null)
    .join(" · ");

  return {
    title: "Invoice",
    numberLine: `${doc.number} · ${formatDate(doc.issueDate)}`,
    dueLine: dueLine(doc.dueDate, doc.termsDays),
    supplierName: doc.supplier.legalName,
    supplierTradingName:
      doc.supplier.tradingName && doc.supplier.tradingName !== doc.supplier.legalName
        ? doc.supplier.tradingName
        : null,
    supplierIds,
    supplierAddress: doc.supplier.address,
    billToName: doc.billTo.legalName,
    billToAddress: doc.billTo.address,
    billToTin: doc.billTo.tin,
    workName: [doc.contract.name, doc.contract.reference].filter(Boolean).join(" · "),
    workPeriod: depositDateLine(doc) ?? formatPeriod({ from: doc.periodFrom, to: doc.periodTo }),
    lines: doc.lines.map((l) => ({
      description: l.description,
      source: lineSource(l),
      quantity: printedQuantity(l),
      rate: printedRate(l),
      amount: money(l.amountKobo),
    })),
    totals,
    vatNote,
    paymentBreakdown,
    whtNote,
    vatProofNote: vatWithheld > 0n ? vatProofRequest(doc.number, vatWithheld, money) : null,
    bankName: withheld ? "" : doc.bank.bankName,
    accountName: withheld ? "" : doc.bank.accountName,
    accountNumber: withheld ? "" : formatAccountNumber(doc.bank.accountNumber),
    bankWithheld: withheld,
    bankTrustLine: bankTrustLine(trust, doc.supplier.tradingName ?? doc.supplier.legalName),
    narration: narrationLine(doc.number),
    amountToPayKobo,
  };
}

/** The PDF's file name: "INV-0412.pdf". */
export function invoiceFileName(number: string): string {
  return `${number.replace(/[^A-Za-z0-9-]/g, "")}.pdf`;
}
