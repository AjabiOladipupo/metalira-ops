import type { HandMethod } from "@/lib/billing/hand-payments";
import { expensesRepaidKobo } from "@/lib/expenses";
import { koboToMajorString, toKobo, type Kobo } from "@/lib/money";
import {
  REMITTANCE_KIND_LABELS,
  REMITTANCE_STATUS,
  authorityLabel,
  type RemittanceKind,
  type RemittanceStatus,
} from "@/lib/payroll/statutory";
import { csvFile } from "@/server/exports/csv";

/**
 * The accountant pack's files (slice L2.12, decision 41): pure, so tests/unit/reports checks
 * every total to the kobo. The server reads the rows under the person's own RLS
 * (./accountant-pack-data.ts) and zips what this returns.
 *
 * - Amounts are naira with two decimals and no ₦ or grouping ("642312.50"), straight from kobo;
 *   every file ends with a Total row that is the sum of its rows, added in kobo.
 * - Months are calendar months of the date each record is counted on: an invoice or credit note
 *   by its issue date, a payment and what it paid by the bank's value date, a payroll run by its
 *   pay date.
 * - Never in any file: NIN, BVN, bank or account numbers, RSA PIN, TIN of a person, phone,
 *   email, address, or a free-text reason. Payroll names a worker by first and last name and
 *   staff ID only (owner's answer 7: owner and Finance, as on the payroll screens).
 * - VAT is reported as invoiced (accrual), with VAT withheld by clients, the cash received and
 *   VAT collected on a cash basis (slice AC.1, the accountant's answer 3; money review M3): per
 *   allocation, (cash + WHT + VAT withheld) x invoice VAT / the invoice's gross total, rounded
 *   half away from zero, less that allocation's VAT withheld, never below 0 (`vatCollected`).
 */

export interface PackInvoice {
  number: string;
  issueDate: string;
  dueDate: string;
  clientName: string;
  contractReference: string;
  periodFrom: string;
  periodTo: string;
  subtotalKobo: Kobo;
  vatRateBps: number;
  vatKobo: Kobo;
  totalKobo: Kobo;
  expectedWhtKobo: Kobo;
  /** From `invoice_balances`, as on the invoice page the day the pack is made. */
  paidKobo: Kobo;
  whtRecordedKobo: Kobo;
  vatWithheldKobo: Kobo;
  /** Credit notes against it, positive: an amount taken off the total. */
  creditedKobo: Kobo;
  /** What credit notes gave back beyond what was owed (`invoice_balances.released_kobo`). */
  releasedKobo: Kobo;
  /** Total − paid − WHT − VAT withheld − credited + released (`invoice_balances`). */
  outstandingKobo: Kobo;
  /**
   * FP.5 (money review L1): the VAT tax point when it isn't the issue date: a deposit received by
   * transfer before its invoice (answer 7), its date of payment. Accrual VAT is reported in that
   * month. Confirm with the accountant (docs/RULES_NIGERIA.md).
   */
  vatPointDate?: string;
}

/**
 * A credit note, with the database's sign (money review H1): amounts are negative, as stored in
 * `credit_notes` (subtotal below zero, VAT zero or below, total = subtotal + VAT). Every file
 * prints them negative and nets by adding: invoiced + credited.
 */
export interface PackCreditNote {
  number: string;
  issueDate: string;
  invoiceNumber: string;
  clientName: string;
  /** Below zero. */
  subtotalKobo: Kobo;
  /** Zero or below. */
  vatKobo: Kobo;
  /** Below zero: subtotal + VAT. */
  totalKobo: Kobo;
}

/** A `credit_notes` row as the loader reads it (amounts as text, cast from bigint). */
export interface CreditNoteRow {
  number: string;
  issue_date: string;
  invoice_id: string;
  client_id: string;
  subtotal_kobo: string;
  vat_kobo: string;
  total_kobo: string;
}

/**
 * One credit note row for the pack, keeping the stored sign. Refuses a row whose sign is not
 * the database's (a positive amount would be added the wrong way), so a change in how credit
 * notes are stored fails loudly here rather than doubling a total.
 */
export function packCreditNote(
  row: CreditNoteRow,
  invoiceNumbers: ReadonlyMap<string, string>,
  clientNames: ReadonlyMap<string, string>,
): PackCreditNote {
  const subtotalKobo = toKobo(row.subtotal_kobo);
  const vatKobo = toKobo(row.vat_kobo);
  const totalKobo = toKobo(row.total_kobo);
  // FP.5 (money review M3): a note of nothing reverses a final invoice a 100% deposit brought to
  // nothing, so zero is allowed; a positive amount never is.
  if (subtotalKobo > 0n || vatKobo > 0n || totalKobo !== subtotalKobo + vatKobo) {
    throw new RangeError("packCreditNote: a credit note's amounts must be negative");
  }
  return {
    number: row.number,
    issueDate: row.issue_date,
    invoiceNumber: invoiceNumbers.get(row.invoice_id) ?? "",
    clientName: clientNames.get(row.client_id) ?? "",
    subtotalKobo,
    vatKobo,
    totalKobo,
  };
}

export interface PackPayment {
  valueDate: string;
  clientName: string;
  amountKobo: Kobo;
  /** "Matched automatically" or "Confirmed by a person". */
  confirmation: "auto" | "person";
  /**
   * Slice 13.8: how it was paid, when a person entered it and no bank statement shows it yet. Its
   * amount and VAT stay out of the bank's columns and have their own.
   */
  byHand?: HandMethod;
}

/** One allocation row (a reversal is negative), dated by its payment's value date. */
export interface PackAllocation {
  date: string;
  clientName: string;
  /** Cash from a payment; credit applied is not cash. */
  fromPayment: boolean;
  amountKobo: Kobo;
  whtKobo: Kobo;
  vatWithheldKobo: Kobo;
  /**
   * VAT collected on this allocation (cash basis, AC.1, `vatCollected`): the VAT in what it
   * settled less its VAT withheld, never below 0; 0 for credit applied. A reversal is negative.
   */
  vatCollectedKobo: Kobo;
  /** Of a payment entered by hand that no bank statement shows (slice 13.8). */
  byHand?: boolean;
}

export interface PackReceipt {
  number: string;
  issuedOn: string;
  valueDate: string;
  clientName: string;
  amountKobo: Kobo;
  allocatedKobo: Kobo;
  creditKeptKobo: Kobo;
  cancelled: boolean;
}

export interface PackRunTotals {
  grossKobo: Kobo;
  payeKobo: Kobo;
  pensionEmployeeKobo: Kobo;
  pensionEmployerKobo: Kobo;
  nhfKobo: Kobo;
  nsitfKobo: Kobo;
  itfKobo: Kobo;
  otherDeductionsKobo: Kobo;
  netKobo: Kobo;
  employerCostKobo: Kobo;
}

export interface PackRun {
  payDate: string;
  periodStart: string;
  periodEnd: string;
  kind: "regular" | "off_cycle";
  workerCount: number;
  totals: PackRunTotals;
}

export interface PackPayslip extends PackRunTotals {
  payDate: string;
  periodStart: string;
  periodEnd: string;
  runKind: "regular" | "off_cycle";
  workerName: string;
  staffId: string;
}

export interface PackRemittance {
  payDate: string;
  periodStart: string;
  periodEnd: string;
  kind: RemittanceKind;
  authorityName: string | null;
  workerCount: number;
  amountKobo: Kobo;
  dueDate: string | null;
  status: RemittanceStatus;
  voided: boolean;
  paidOn: string | null;
  paidAmountKobo: Kobo | null;
}

export interface AccountantPackInput {
  companyName: string;
  year: string;
  madeOn: string;
  /** Null when the person's role hides that part or it is off; the README says which. */
  invoices: readonly PackInvoice[] | null;
  creditNotes: readonly PackCreditNote[] | null;
  payments: readonly PackPayment[] | null;
  allocations: readonly PackAllocation[] | null;
  receipts: readonly PackReceipt[] | null;
  runs: readonly PackRun[] | null;
  /** Slice 3.6; absent or empty when none was paid. */
  allowances?: readonly PackAllowance[] | null;
  payslips: readonly PackPayslip[] | null;
  remittances: readonly PackRemittance[] | null;
  /** Slice 3.11: absent unless someone's released cost in the year is split. */
  costSplit?: readonly PackCostSplit[] | null;
  /** Parts left out, in plain words, for the README. */
  leftOut: readonly string[];
}

export interface PackFile {
  name: string;
  content: string;
  rows: number;
}

const naira = koboToMajorString;

function sumKobo<T>(rows: readonly T[], pick: (row: T) => Kobo): Kobo {
  return rows.reduce((n, r) => n + pick(r), 0n);
}

function month(date: string): string {
  return date.slice(0, 7);
}

/** "7.5%" from 750 basis points. */
export function bpsPercent(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const rest = Math.abs(bps % 100);
  if (rest === 0) return `${whole}%`;
  return `${whole}.${String(rest).padStart(2, "0").replace(/0$/, "")}%`;
}

function sortedKeys<T extends { month: string; clientName: string }>(map: Map<string, T>): T[] {
  return [...map.values()].sort(
    (a, b) => a.month.localeCompare(b.month) || a.clientName.localeCompare(b.clientName, "en"),
  );
}

// ---------------------------------------------------------------------------------------------
// Sales
// ---------------------------------------------------------------------------------------------

export const INVOICE_COLUMNS = [
  "Invoice",
  "Issue date",
  "Due date",
  "Client",
  "Contract",
  "Period from",
  "Period to",
  "Before VAT",
  "VAT rate",
  "VAT",
  "Total",
  "WHT expected",
  "Paid",
  "WHT recorded",
  "VAT withheld",
  "Credited",
  "Released (returned as credit)",
  "Outstanding",
] as const;

export function invoicesFile(rows: readonly PackInvoice[]): PackFile {
  const sorted = [...rows].sort(
    (a, b) => a.issueDate.localeCompare(b.issueDate) || a.number.localeCompare(b.number),
  );
  const t = (pick: (r: PackInvoice) => Kobo) => naira(sumKobo(rows, pick));
  return {
    name: "invoices.csv",
    rows: sorted.length,
    content: csvFile(INVOICE_COLUMNS, [
      ...sorted.map((r) => [
        r.number,
        r.issueDate,
        r.dueDate,
        r.clientName,
        r.contractReference,
        r.periodFrom,
        r.periodTo,
        naira(r.subtotalKobo),
        r.vatKobo === 0n && r.vatRateBps === 0 ? "" : bpsPercent(r.vatRateBps),
        naira(r.vatKobo),
        naira(r.totalKobo),
        naira(r.expectedWhtKobo),
        naira(r.paidKobo),
        naira(r.whtRecordedKobo),
        naira(r.vatWithheldKobo),
        naira(r.creditedKobo),
        naira(r.releasedKobo),
        naira(r.outstandingKobo),
      ]),
      [
        "Total",
        "",
        "",
        "",
        "",
        "",
        "",
        t((r) => r.subtotalKobo),
        "",
        t((r) => r.vatKobo),
        t((r) => r.totalKobo),
        t((r) => r.expectedWhtKobo),
        t((r) => r.paidKobo),
        t((r) => r.whtRecordedKobo),
        t((r) => r.vatWithheldKobo),
        t((r) => r.creditedKobo),
        t((r) => r.releasedKobo),
        t((r) => r.outstandingKobo),
      ],
    ]),
  };
}

export const CREDIT_NOTE_COLUMNS = [
  "Credit note",
  "Issue date",
  "Invoice",
  "Client",
  "Before VAT",
  "VAT",
  "Total",
] as const;

export function creditNotesFile(rows: readonly PackCreditNote[]): PackFile {
  const sorted = [...rows].sort(
    (a, b) => a.issueDate.localeCompare(b.issueDate) || a.number.localeCompare(b.number),
  );
  return {
    name: "credit-notes.csv",
    rows: sorted.length,
    content: csvFile(CREDIT_NOTE_COLUMNS, [
      ...sorted.map((r) => [
        r.number,
        r.issueDate,
        r.invoiceNumber,
        r.clientName,
        naira(r.subtotalKobo),
        naira(r.vatKobo),
        naira(r.totalKobo),
      ]),
      [
        "Total",
        "",
        "",
        "",
        naira(sumKobo(rows, (r) => r.subtotalKobo)),
        naira(sumKobo(rows, (r) => r.vatKobo)),
        naira(sumKobo(rows, (r) => r.totalKobo)),
      ],
    ]),
  };
}

export const SALES_COLUMNS = [
  "Month",
  "Client",
  "Invoices",
  "Invoiced before VAT",
  "Invoiced VAT",
  "Invoiced total",
  "Credit notes",
  "Credited before VAT",
  "Credited VAT",
  "Credited total",
  "Net total",
] as const;

type ClientRow = { clientName: string };

/**
 * Sales by month and client. `credits` is null when the role can't read credit notes: the
 * credit-note and net columns are then left out rather than printed as 0.00 (money re-review L-b),
 * and the README's "Left out" says so.
 */
export function salesByMonthFile(
  invoices: readonly PackInvoice[],
  credits: readonly PackCreditNote[] | null,
): PackFile {
  const withCredits = credits !== null;
  const groups = new Map<
    string,
    { month: string; clientName: string; inv: PackInvoice[]; cn: PackCreditNote[] }
  >();
  const add = (date: string, r: ClientRow) => {
    const key = `${month(date)}|${r.clientName}`;
    const cur = groups.get(key) ?? {
      month: month(date),
      clientName: r.clientName,
      inv: [],
      cn: [],
    };
    groups.set(key, cur);
    return cur;
  };
  for (const r of invoices) add(r.issueDate, r).inv.push(r);
  for (const r of credits ?? []) add(r.issueDate, r).cn.push(r);
  const rows = sortedKeys(groups);
  const line = (
    label: [string, string],
    inv: readonly PackInvoice[],
    cn: readonly PackCreditNote[],
  ) => {
    const invTotal = sumKobo(inv, (r) => r.totalKobo);
    return [
      ...label,
      String(inv.length),
      naira(sumKobo(inv, (r) => r.subtotalKobo)),
      naira(sumKobo(inv, (r) => r.vatKobo)),
      naira(invTotal),
      ...(withCredits ? creditCells(cn, invTotal) : []),
    ];
  };
  const creditCells = (cn: readonly PackCreditNote[], invTotal: Kobo) => {
    const cnTotal = sumKobo(cn, (r) => r.totalKobo);
    return [
      String(cn.length),
      naira(sumKobo(cn, (r) => r.subtotalKobo)),
      naira(sumKobo(cn, (r) => r.vatKobo)),
      naira(cnTotal),
      // Credit notes are negative (H1): net = invoiced + credited.
      naira(invTotal + cnTotal),
    ];
  };
  return {
    name: "sales-by-month-and-client.csv",
    rows: rows.length,
    content: csvFile(withCredits ? SALES_COLUMNS : SALES_COLUMNS.slice(0, 6), [
      ...rows.map((g) => line([g.month, g.clientName], g.inv, g.cn)),
      line(["Total", ""], invoices, credits ?? []),
    ]),
  };
}

// ---------------------------------------------------------------------------------------------
// Money in
// ---------------------------------------------------------------------------------------------

export const PAYMENT_COLUMNS = ["Value date", "Client", "Amount", "How it was matched"] as const;

/** Slice 13.8: an extra column, only in a pack that has payments entered by hand. */
export const HAND_COLUMN = "Entered by hand (not on a statement)";

const HAND_PAID: Record<HandMethod, string> = {
  transfer: "Entered by hand: bank transfer",
  cheque: "Entered by hand: cheque",
  cash: "Entered by hand: cash",
};

const banked = <T extends { byHand?: unknown }>(rows: readonly T[]) =>
  rows.filter((r) => !r.byHand);
const handed = <T extends { byHand?: unknown }>(rows: readonly T[]) =>
  rows.filter((r) => Boolean(r.byHand));

const withHand = (columns: readonly string[], hand: boolean, ...more: string[]): string[] =>
  hand ? [...columns, ...more] : [...columns];

export function paymentsFile(rows: readonly PackPayment[]): PackFile {
  const sorted = [...rows].sort(
    (a, b) => a.valueDate.localeCompare(b.valueDate) || a.clientName.localeCompare(b.clientName),
  );
  const hand = handed(rows).length > 0;
  return {
    name: "payments.csv",
    rows: sorted.length,
    content: csvFile(withHand(PAYMENT_COLUMNS, hand, HAND_COLUMN), [
      ...sorted.map((r) => [
        r.valueDate,
        r.clientName,
        naira(r.byHand ? 0n : r.amountKobo),
        r.byHand
          ? HAND_PAID[r.byHand]
          : r.confirmation === "auto"
            ? "Matched automatically"
            : "Confirmed by a person",
        ...(hand ? [naira(r.byHand ? r.amountKobo : 0n)] : []),
      ]),
      [
        "Total",
        "",
        naira(sumKobo(banked(rows), (r) => r.amountKobo)),
        "",
        ...(hand ? [naira(sumKobo(handed(rows), (r) => r.amountKobo))] : []),
      ],
    ]),
  };
}

export const RECEIPT_COLUMNS = [
  "Receipt",
  "Issued on",
  "Value date",
  "Client",
  "Amount",
  "Paid to invoices",
  "Kept as credit",
  "Status",
] as const;

/** Cancelled receipts are listed but left out of the Total row. */
export function receiptsFile(rows: readonly PackReceipt[]): PackFile {
  const sorted = [...rows].sort(
    (a, b) => a.issuedOn.localeCompare(b.issuedOn) || a.number.localeCompare(b.number),
  );
  const standing = rows.filter((r) => !r.cancelled);
  return {
    name: "receipts.csv",
    rows: sorted.length,
    content: csvFile(RECEIPT_COLUMNS, [
      ...sorted.map((r) => [
        r.number,
        r.issuedOn,
        r.valueDate,
        r.clientName,
        naira(r.amountKobo),
        naira(r.allocatedKobo),
        naira(r.creditKeptKobo),
        r.cancelled ? "Cancelled" : "Issued",
      ]),
      [
        "Total (issued only)",
        "",
        "",
        "",
        naira(sumKobo(standing, (r) => r.amountKobo)),
        naira(sumKobo(standing, (r) => r.allocatedKobo)),
        naira(sumKobo(standing, (r) => r.creditKeptKobo)),
        "",
      ],
    ]),
  };
}

export const COLLECTIONS_COLUMNS = [
  "Month",
  "Client",
  "Payments",
  "Cash received",
  "Paid to invoices",
  "WHT deducted",
  "VAT withheld",
] as const;

export function collectionsByMonthFile(
  payments: readonly PackPayment[],
  allocations: readonly PackAllocation[],
): PackFile {
  const groups = new Map<
    string,
    { month: string; clientName: string; pay: PackPayment[]; alloc: PackAllocation[] }
  >();
  const add = (date: string, r: ClientRow) => {
    const key = `${month(date)}|${r.clientName}`;
    const cur = groups.get(key) ?? {
      month: month(date),
      clientName: r.clientName,
      pay: [],
      alloc: [],
    };
    groups.set(key, cur);
    return cur;
  };
  const hand = handed(payments).length > 0;
  for (const p of payments) add(p.valueDate, p).pay.push(p);
  for (const a of allocations) add(a.date, a).alloc.push(a);
  const line = (
    label: [string, string],
    pay: readonly PackPayment[],
    alloc: readonly PackAllocation[],
  ) => [
    ...label,
    String(banked(pay).length),
    naira(sumKobo(banked(pay), (r) => r.amountKobo)),
    naira(
      sumKobo(
        banked(alloc).filter((a) => a.fromPayment),
        (r) => r.amountKobo,
      ),
    ),
    naira(sumKobo(alloc, (r) => r.whtKobo)),
    naira(sumKobo(alloc, (r) => r.vatWithheldKobo)),
    ...(hand ? [naira(sumKobo(handed(pay), (r) => r.amountKobo))] : []),
  ];
  return {
    name: "collections-by-month-and-client.csv",
    rows: groups.size,
    content: csvFile(withHand(COLLECTIONS_COLUMNS, hand, HAND_COLUMN), [
      ...sortedKeys(groups).map((g) => line([g.month, g.clientName], g.pay, g.alloc)),
      line(["Total", ""], payments, allocations),
    ]),
  };
}

// ---------------------------------------------------------------------------------------------
// VAT (the report carried forward out of Phase 6, owner's answer 8)
// ---------------------------------------------------------------------------------------------

export const VAT_COLUMNS = [
  "Month",
  "VAT on invoices issued",
  "VAT on credit notes",
  "Net VAT invoiced",
  "VAT collected (cash basis)",
  "VAT withheld by clients",
  "Cash paid to invoices",
] as const;

/** Slice 13.8 (the accountant to confirm): VAT on money no bank statement shows, on its own. */
export const VAT_HAND_COLUMNS = [
  "VAT on payments entered by hand (not on a statement)",
  "Payments entered by hand (not on a statement)",
] as const;

export function vatByMonthFile(
  year: string,
  invoices: readonly PackInvoice[],
  credits: readonly PackCreditNote[],
  allocations: readonly PackAllocation[],
): PackFile {
  const hand = handed(allocations).length > 0;
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
  const line = (
    label: string,
    inv: readonly PackInvoice[],
    cn: readonly PackCreditNote[],
    alloc: readonly PackAllocation[],
  ) => {
    const vat = sumKobo(inv, (r) => r.vatKobo);
    const cnVat = sumKobo(cn, (r) => r.vatKobo);
    return [
      label,
      naira(vat),
      naira(cnVat),
      naira(vat + cnVat),
      naira(sumKobo(banked(alloc), (r) => r.vatCollectedKobo)),
      naira(sumKobo(alloc, (r) => r.vatWithheldKobo)),
      naira(
        sumKobo(
          banked(alloc).filter((a) => a.fromPayment),
          (r) => r.amountKobo,
        ),
      ),
      ...(hand
        ? [
            naira(sumKobo(handed(alloc), (r) => r.vatCollectedKobo)),
            naira(sumKobo(handed(alloc), (r) => r.amountKobo)),
          ]
        : []),
    ];
  };
  return {
    name: "vat-by-month.csv",
    rows: 12,
    content: csvFile(withHand(VAT_COLUMNS, hand, ...VAT_HAND_COLUMNS), [
      ...months.map((m) =>
        line(
          m,
          invoices.filter((r) => month(r.vatPointDate ?? r.issueDate) === m),
          credits.filter((r) => month(r.issueDate) === m),
          allocations.filter((r) => month(r.date) === m),
        ),
      ),
      line("Total", invoices, credits, allocations),
    ]),
  };
}

// ---------------------------------------------------------------------------------------------
// Payroll
// ---------------------------------------------------------------------------------------------

const PAY_COLUMNS = [
  "Gross",
  "PAYE",
  "Pension (employee)",
  "Pension (employer)",
  "NHF",
  "NSITF",
  "ITF",
  "Other deductions",
  "Net pay",
  "Employer cost",
] as const;

function payCells(t: PackRunTotals): string[] {
  return [
    naira(t.grossKobo),
    naira(t.payeKobo),
    naira(t.pensionEmployeeKobo),
    naira(t.pensionEmployerKobo),
    naira(t.nhfKobo),
    naira(t.nsitfKobo),
    naira(t.itfKobo),
    naira(t.otherDeductionsKobo),
    naira(t.netKobo),
    naira(t.employerCostKobo),
  ];
}

export function addTotals(rows: readonly PackRunTotals[]): PackRunTotals {
  return {
    grossKobo: sumKobo(rows, (r) => r.grossKobo),
    payeKobo: sumKobo(rows, (r) => r.payeKobo),
    pensionEmployeeKobo: sumKobo(rows, (r) => r.pensionEmployeeKobo),
    pensionEmployerKobo: sumKobo(rows, (r) => r.pensionEmployerKobo),
    nhfKobo: sumKobo(rows, (r) => r.nhfKobo),
    nsitfKobo: sumKobo(rows, (r) => r.nsitfKobo),
    itfKobo: sumKobo(rows, (r) => r.itfKobo),
    otherDeductionsKobo: sumKobo(rows, (r) => r.otherDeductionsKobo),
    netKobo: sumKobo(rows, (r) => r.netKobo),
    employerCostKobo: sumKobo(rows, (r) => r.employerCostKobo),
  };
}

/**
 * Slice 3.2: a trailing column, only in a pack with expenses repaid, so net pay still reconciles:
 * gross less PAYE, pension, NHF and other deductions, plus this, is net pay.
 */
const REPAID_COLUMN = "Expenses repaid (in net pay)";
const anyRepaid = (rows: readonly PackRunTotals[]) =>
  rows.some((r) => expensesRepaidKobo(r) !== 0n);
const repaidCell = (on: boolean, t: PackRunTotals) => (on ? [naira(expensesRepaidKobo(t))] : []);

export const PAYROLL_MONTH_COLUMNS = ["Month", "Runs", "Payslips", ...PAY_COLUMNS] as const;

/** Released runs by the month of their pay date (regular and off-cycle). */
export function payrollByMonthFile(runs: readonly PackRun[]): PackFile {
  const groups = new Map<string, PackRun[]>();
  for (const r of runs) {
    const m = month(r.payDate);
    groups.set(m, [...(groups.get(m) ?? []), r]);
  }
  const repaid = anyRepaid(runs.map((r) => r.totals));
  const line = (label: string, list: readonly PackRun[]) => [
    label,
    String(list.length),
    String(list.reduce((n, r) => n + r.workerCount, 0)),
    ...payCells(addTotals(list.map((r) => r.totals))),
    ...repaidCell(repaid, addTotals(list.map((r) => r.totals))),
  ];
  const months = [...groups.keys()].sort();
  return {
    name: "payroll-by-month.csv",
    rows: months.length,
    content: csvFile(
      [...PAYROLL_MONTH_COLUMNS, ...(repaid ? [REPAID_COLUMN] : [])],
      [...months.map((m) => line(m, groups.get(m)!)), line("Total", runs)],
    ),
  };
}

export const PAYSLIP_COLUMNS = [
  "Pay date",
  "Period from",
  "Period to",
  "Run",
  "Worker",
  "Staff ID",
  ...PAY_COLUMNS,
] as const;

export function payrollPerWorkerFile(rows: readonly PackPayslip[]): PackFile {
  const sorted = [...rows].sort(
    (a, b) =>
      a.payDate.localeCompare(b.payDate) ||
      a.runKind.localeCompare(b.runKind) ||
      a.workerName.localeCompare(b.workerName, "en") ||
      a.staffId.localeCompare(b.staffId),
  );
  const repaid = anyRepaid(rows);
  return {
    name: "payroll-per-worker.csv",
    rows: sorted.length,
    content: csvFile(
      [...PAYSLIP_COLUMNS, ...(repaid ? [REPAID_COLUMN] : [])],
      [
        ...sorted.map((r) => [
          r.payDate,
          r.periodStart,
          r.periodEnd,
          r.runKind === "off_cycle" ? "Off-cycle" : "Regular",
          r.workerName,
          r.staffId,
          ...payCells(r),
          ...repaidCell(repaid, r),
        ]),
        [
          "Total",
          "",
          "",
          "",
          "",
          "",
          ...payCells(addTotals(rows)),
          ...repaidCell(repaid, addTotals(rows)),
        ],
      ],
    ),
  };
}

/** Slice 3.11: one part of a split person's released labour cost in one month worked. */
export interface PackCostSplit {
  month: string;
  workerName: string;
  staffId: string;
  /** "Grant", "Project", "Site" or "Overhead". */
  kind: string;
  name: string;
  percent: string;
  amountKobo: bigint;
}

export const COST_SPLIT_COLUMNS = [
  "Month worked",
  "Worker",
  "Staff ID",
  "Charged to",
  "Name",
  "Percentage",
  "Employer cost",
] as const;

export function costSplitFile(rows: readonly PackCostSplit[]): PackFile {
  const sorted = [...rows].sort(
    (a, b) =>
      a.month.localeCompare(b.month) ||
      a.workerName.localeCompare(b.workerName, "en") ||
      a.staffId.localeCompare(b.staffId) ||
      a.kind.localeCompare(b.kind) ||
      a.name.localeCompare(b.name, "en"),
  );
  return {
    name: "labour-cost-by-split.csv",
    rows: sorted.length,
    content: csvFile(COST_SPLIT_COLUMNS, [
      ...sorted.map((r) => [
        r.month,
        r.workerName,
        r.staffId,
        r.kind,
        r.name,
        r.percent,
        naira(r.amountKobo),
      ]),
      ["Total", "", "", "", "", "", naira(sumKobo(rows, (r) => r.amountKobo))],
    ]),
  };
}

/** Slice 3.6: what one payslip paid under one named allowance, unpaid leave taken off. */
export interface PackAllowance {
  payDate: string;
  periodStart: string;
  periodEnd: string;
  workerName: string;
  staffId: string;
  allowance: string;
  amountKobo: Kobo;
}

/** Only for a company that paid named allowances in the year, so other packs are unchanged. */
export function allowancesFile(rows: readonly PackAllowance[]): PackFile {
  const sorted = [...rows].sort(
    (a, b) =>
      a.payDate.localeCompare(b.payDate) ||
      a.workerName.localeCompare(b.workerName, "en") ||
      a.staffId.localeCompare(b.staffId) ||
      a.allowance.localeCompare(b.allowance, "en"),
  );
  return {
    name: "allowances-per-worker.csv",
    rows: sorted.length,
    content: csvFile(
      ["Pay date", "Period from", "Period to", "Worker", "Staff ID", "Allowance", "Amount"],
      sorted.map((r) => [
        r.payDate,
        r.periodStart,
        r.periodEnd,
        r.workerName,
        r.staffId,
        r.allowance,
        naira(r.amountKobo),
      ]),
    ),
  };
}

export const REMITTANCE_COLUMNS = [
  "Pay date",
  "Period from",
  "Period to",
  "Remittance",
  "Authority",
  "Workers",
  "Amount",
  "Due date",
  "Status",
  "Paid on",
  "Amount paid",
] as const;

/** Voided remittances (their run was reversed) are listed but left out of the Total row. */
export function remittancesFile(rows: readonly PackRemittance[]): PackFile {
  const sorted = [...rows].sort(
    (a, b) => a.payDate.localeCompare(b.payDate) || a.kind.localeCompare(b.kind),
  );
  const standing = rows.filter((r) => !r.voided);
  return {
    name: "remittances.csv",
    rows: sorted.length,
    content: csvFile(REMITTANCE_COLUMNS, [
      ...sorted.map((r) => [
        r.payDate,
        r.periodStart,
        r.periodEnd,
        REMITTANCE_KIND_LABELS[r.kind],
        authorityLabel(r.kind, r.authorityName),
        String(r.workerCount),
        naira(r.amountKobo),
        r.dueDate ?? "",
        r.voided ? "Voided" : REMITTANCE_STATUS[r.status].label,
        r.paidOn ?? "",
        r.paidAmountKobo === null ? "" : naira(r.paidAmountKobo),
      ]),
      [
        "Total (not voided)",
        "",
        "",
        "",
        "",
        "",
        naira(sumKobo(standing, (r) => r.amountKobo)),
        "",
        "",
        "",
        naira(sumKobo(standing, (r) => r.paidAmountKobo ?? 0n)),
      ],
    ]),
  };
}

// ---------------------------------------------------------------------------------------------
// The pack
// ---------------------------------------------------------------------------------------------

function readme(input: AccountantPackInput, files: readonly PackFile[]): string {
  const lines = [
    `Accountant pack for ${input.year}`,
    input.companyName,
    `Made with Metalira Ops on ${input.madeOn}.`,
    "",
    "Files",
    ...files.map((f) => `- ${f.name}: ${f.rows} ${f.rows === 1 ? "row" : "rows"}`),
    "",
    "How to read it",
    "- Amounts are in naira with two decimals. Each file ends with a Total row.",
    "- Invoices and credit notes count in the month of their issue date; payments, WHT and VAT withheld in the month of the bank's value date; payroll in the month of its pay date.",
    "- WHT and VAT withheld on client credit applied to an invoice (no bank payment of its own) count in the month the credit was applied, by Lagos time, not by a bank value date.",
    "- Credit notes are shown as negative amounts, as in your books (credit-notes.csv, sales-by-month-and-client.csv and vat-by-month.csv). Net figures add them: invoiced plus credited.",
    "- invoices.csv is the exception: Paid, WHT recorded, VAT withheld and Credited are positive amounts taken off the invoice's total, and Released (returned as credit) is what a credit note gave back beyond what was still owed (WHT or VAT withheld kept, or credit for the client). Each row adds up: Total = Paid + WHT recorded + VAT withheld + Credited − Released + Outstanding.",
    "- Paid, credited and outstanding on invoices are as they stood on the day the pack was made.",
    "- Payroll counts released runs only. Runs still in review or approved and not yet released are left out.",
    "- VAT: vat-by-month.csv shows VAT on invoices issued (accrual), VAT on credit notes, VAT collected on a cash basis, VAT your clients withheld and the cash paid to invoices.",
    "- VAT collected (cash basis), from your accountant's answer of 4 Dec 2026 (proportional, never VAT first): for each payment, the VAT in what it settled is (cash + WHT deducted + VAT withheld) x the invoice's VAT / the invoice's gross total, rounded to the kobo per payment (half a kobo rounds away from zero, so a reversed payment takes back exactly what it counted). VAT collected is that less the VAT the client withheld on the same payment, never below 0. So a client that withholds all the VAT shows 0 here (what it withheld is in VAT withheld by clients), and a client that usually withholds but paid gross shows the VAT as collected. Client credit applied to an invoice is not new cash and counts no VAT collected.",
    "- Confirmed by your accountant (4 Dec 2026): these figures treat the WHT a client deducts as consideration received with the payment, so it counts as payment received (cash-basis VAT = (net cash + WHT deducted) x the VAT fraction), and work VAT collected per payment as above. A client that withholds VAT but pays in full has the full VAT counted as collected.",
    ...(input.payments?.some((p) => p.byHand)
      ? [
          "- Payments entered by hand: a person recorded that the client paid and no bank statement shows it yet (cash may never be on one). They have their own columns in the files of payments and of VAT by month, dated the day typed, and are never in Amount, Cash received, VAT collected or Cash paid to invoices. Once a bank statement shows the payment it moves to those columns, in the month of the bank's value date. WHT and VAT withheld include what was recorded with them. Paid on invoices.csv includes them.",
        ]
      : []),
    ...(input.costSplit
      ? [
          "- labour-cost-by-split.csv: the released employer cost of people whose cost is split across grants, projects, sites or overhead, by the month worked (not the pay date) and the percentages in force that month. It changes reports only, never anyone's pay.",
        ]
      : []),
    "- No account numbers, NIN, BVN, RSA PIN, phone numbers or email addresses are in this pack.",
  ];
  if (input.leftOut.length > 0) {
    lines.push("", "Left out", ...input.leftOut.map((l) => `- ${l}`));
  }
  return `${lines.join("\r\n")}\r\n`;
}

/** Every file of the pack, README first, for the parts the person may see. */
export function accountantPackFiles(input: AccountantPackInput): PackFile[] {
  const files: PackFile[] = [];
  if (input.invoices) {
    files.push(invoicesFile(input.invoices));
    if (input.creditNotes) files.push(creditNotesFile(input.creditNotes));
    files.push(salesByMonthFile(input.invoices, input.creditNotes));
  }
  if (input.payments) files.push(paymentsFile(input.payments));
  if (input.receipts) files.push(receiptsFile(input.receipts));
  if (input.payments && input.allocations) {
    files.push(collectionsByMonthFile(input.payments, input.allocations));
  }
  if (input.invoices && input.creditNotes && input.allocations) {
    files.push(vatByMonthFile(input.year, input.invoices, input.creditNotes, input.allocations));
  }
  if (input.runs) files.push(payrollByMonthFile(input.runs));
  if (input.payslips) files.push(payrollPerWorkerFile(input.payslips));
  if (input.costSplit) files.push(costSplitFile(input.costSplit));
  if (input.allowances?.length) files.push(allowancesFile(input.allowances));
  if (input.remittances) files.push(remittancesFile(input.remittances));
  const notes = readme(input, files);
  return [{ name: "README.txt", content: notes, rows: 0 }, ...files];
}

/** "accountant-pack-2026.zip". */
export function accountantPackFileName(year: string): string {
  return `accountant-pack-${year}.zip`;
}
