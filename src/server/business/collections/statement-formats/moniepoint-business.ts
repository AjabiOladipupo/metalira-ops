import "server-only";

import { parseStatementAmount, parseXlsxNumberAmount } from "@/lib/billing/statement-amount";
import {
  headerCells,
  normaliseHeader,
  type StatementColumnMap,
} from "@/lib/billing/statement-format";
import type { ParsedStatement } from "@/lib/billing/statement-parse";
import { formatNaira } from "@/lib/money";

import type { StatementTemplate } from "./index";

/**
 * Moniepoint business account statement, Excel export (slice 6.4b). Built from the owner's layout
 * notes with every value masked; the fixture (fixtures/statements/moniepoint-business-sample.xlsx)
 * is made up.
 *
 * Rows 1 to 7 are a title block: A1 "Account Statement"; the account number in C4 as text (the
 * import's account check reads it from there like any title row); and an account summary with
 * labels in V3 to V6 and numbers in X3 to X6 (opening and closing balance, total debit, total
 * credit). Row 8 holds the column titles; E, F, J and M are blank (merged). Lines start on row 9.
 *
 * - Date (A) is an Excel serial number with the time of day as its fraction, Lagos time.
 * - Money: Settlement Debit (N) is the money out, the charge (R) included (N = L + R); Settlement
 *   Credit (O) is the money in, less the charge (O = L − R). Slice 6.4c: a row with a charge
 *   becomes two lines, the transaction at its own amount (L) and a bank charge debit (R), so a
 *   ₦745,250 salary transfer with a ₦50 charge matches its ₦745,250 bank file, and an invoice
 *   paid in full matches on what the client sent. Together they equal N (or O). A row whose L
 *   and R don't add up to N (or O) is refused.
 * - Balance Before (P) and Balance After (Q) sit on every row, so each row is checked on its own
 *   (before − N + O = after): rows that share a time can come out of order. The split lines run
 *   on inside the row: before → before ∓ L → after.
 * - Transaction Ref (I) is the reference; Narration (W) the narration. Beneficiary and source
 *   names (S to V) are never read, so they never reach the database, a log or audit_log.
 * - The last row may be empty, and is passed over like any blank row.
 */

/** Row 8's titles by column; null where the export leaves the cell blank (merged). */
const HEADER: readonly (string | null)[] = [
  "Date", // A
  "Account Name", // B
  "Transaction Type", // C
  "Transaction Status", // D
  null, // E
  null, // F
  "Terminal ID", // G
  "RRN", // H
  "Transaction Ref", // I
  null, // J
  "Reversal Status", // K
  "Transaction Amount (NGN)", // L
  null, // M
  "Settlement Debit (NGN)", // N
  "Settlement Credit (NGN)", // O
  "Balance Before (NGN)", // P
  "Balance After (NGN)", // Q
  "Charge (NGN)", // R
  "Beneficiary", // S
  "Beneficiary Institution", // T
  "Source", // U
  "Source Institution", // V
  "Narration", // W
];

const HEADER_ROW = 8;
const COL = {
  date: 0,
  ref: 8,
  amount: 11,
  debit: 13,
  credit: 14,
  before: 15,
  after: 16,
  charge: 17,
  narration: 22,
};
/** The account summary: label in V (21), number in X (23), rows 3 to 6. */
const SUMMARY = {
  opening: { row: 3, label: "opening balance" },
  closing: { row: 4, label: "closing balance" },
  debit: { row: 5, label: "total debit" },
  credit: { row: 6, label: "total credit" },
} as const;
const SUMMARY_LABEL_COL = 21;
const SUMMARY_VALUE_COL = 23;

const same = (a: string | undefined, b: string) => normaliseHeader(a ?? "") === normaliseHeader(b);

function detect(rows: readonly (readonly string[])[]): boolean {
  if (!same(rows[0]?.[0], "Account Statement")) return false;
  const header = rows[HEADER_ROW - 1];
  if (!header) return false;
  return HEADER.every((title, i) => title === null || same(header[i], title));
}

function columnMap(rows: readonly (readonly string[])[]): StatementColumnMap | null {
  if (!detect(rows)) return null;
  return {
    version: 1,
    headerRow: HEADER_ROW,
    dateColumn: COL.date,
    dateOrder: "dmy",
    narrationColumn: COL.narration,
    amount: { mode: "split", creditColumn: COL.credit, debitColumn: COL.debit },
    balanceColumn: COL.after,
    balanceBeforeColumn: COL.before,
    transactionAmountColumn: COL.amount,
    chargeColumn: COL.charge,
    referenceColumn: COL.ref,
    headers: headerCells(rows, HEADER_ROW),
  };
}

/** A summary number: an exact Excel number cell, else a text amount. Null when unreadable. */
function summaryValue(
  rows: readonly (readonly string[])[],
  numeric: readonly (readonly boolean[])[] | undefined,
  row: number,
  label: string,
): bigint | null {
  const cells = rows[row - 1];
  if (!cells || !normaliseHeader(cells[SUMMARY_LABEL_COL] ?? "").startsWith(label)) return null;
  const text = cells[SUMMARY_VALUE_COL] ?? "";
  const read =
    numeric?.[row - 1]?.[SUMMARY_VALUE_COL] === true
      ? parseXlsxNumberAmount(text)
      : parseStatementAmount(text);
  return read.ok ? read.kobo : null;
}

/**
 * Settlement totals by row: the lines of each row netted back to the row in the file, so a
 * credit's charge line counts against its credit (O = L − R) rather than as a debit.
 */
function settlementTotals(statement: ParsedStatement): { debit: bigint; credit: bigint } {
  const net = new Map<number, bigint>();
  for (const line of statement.lines) {
    const signed = line.direction === "credit" ? line.amountKobo : -line.amountKobo;
    net.set(line.row, (net.get(line.row) ?? 0n) + signed);
  }
  let debit = 0n;
  let credit = 0n;
  for (const n of net.values()) {
    if (n >= 0n) credit += n;
    else debit -= n;
  }
  return { debit, credit };
}

/**
 * The file's own account summary against the lines read (warnings, never a refusal): total debit
 * is the sum of Settlement Debit, total credit the sum of Settlement Credit (each row's lines
 * netted back to its settlement amount), and the opening and closing balances the ends of the run
 * of balances. Amounts only; no name or narration.
 */
function checkSummary(
  rows: readonly (readonly string[])[],
  numeric: readonly (readonly boolean[])[] | undefined,
  statement: ParsedStatement,
): string[] {
  const warnings: string[] = [];
  const read = (key: keyof typeof SUMMARY) =>
    summaryValue(rows, numeric, SUMMARY[key].row, SUMMARY[key].label);
  const compare = (what: string, inFile: bigint | null, fromLines: bigint | null) => {
    if (inFile === null) {
      warnings.push(`The file's ${what} isn't shown or isn't a plain amount, so it isn't checked.`);
    } else if (fromLines !== null && inFile !== fromLines) {
      warnings.push(
        `The file's ${what} is ${formatNaira(inFile)}, but the lines read give ${formatNaira(fromLines)}.`,
      );
    }
  };
  // Every line is counted, refused rows aside; a refused row shows here as a difference.
  const settled = settlementTotals(statement);
  compare("total debit", read("debit"), settled.debit);
  compare("total credit", read("credit"), settled.credit);
  compare("opening balance", read("opening"), statement.openingBalanceKobo);
  compare("closing balance", read("closing"), statement.closingBalanceKobo);
  return warnings;
}

export const moniepointBusiness: StatementTemplate = {
  id: "moniepoint_business_v1",
  label: "Moniepoint business account (XLSX)",
  detect,
  columnMap,
  checkSummary,
};
