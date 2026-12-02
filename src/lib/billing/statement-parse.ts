import {
  parseStatementAmount,
  parseXlsxNumberAmount,
  type StatementAmountResult,
} from "./statement-amount";
import { columnLetter, type DateOrder, type StatementColumnMap } from "./statement-format";

/**
 * Statement rows to lines (slice 6.4; docs/PHASE_6.md "Statement lines (6.4)"). Isomorphic and
 * pure: cells in, lines and problems out, no database and no logging.
 *
 * Every row below the header is accounted for: a line, a refused row with its reason (row number
 * and column only, never the cell's text, so a reason can be shown and stored without the
 * narration), or a row that holds no transaction (no date and no amount, such as an "Opening
 * balance" or a footer). Blank rows are passed over.
 *
 * Narrations are kept exactly as text (a leading `=` or `+` stays a character; nothing is ever
 * evaluated), with control characters turned into spaces and cut at 500 characters.
 */

export const MAX_STATEMENT_LINES = 20_000;
export const MAX_NARRATION_LENGTH = 500;
export const MAX_REFERENCE_LENGTH = 100;
/** Refused rows kept with an import (the count is always complete). */
export const MAX_REFUSED_KEPT = 200;

export type Direction = "credit" | "debit";

export interface ParsedLine {
  /** The row number in the file, counting from 1 (the header row included). */
  row: number;
  valueDate: string;
  narration: string;
  direction: Direction;
  /** Always above zero. */
  amountKobo: bigint;
  balanceKobo: bigint | null;
  bankReference: string | null;
}

export interface RowProblem {
  row: number;
  column: string | null;
  message: string;
}

export interface Totals {
  count: number;
  totalKobo: bigint;
}

export interface ParsedStatement {
  lines: ParsedLine[];
  refused: RowProblem[];
  refusedCount: number;
  /** Rows with no date and no amount: not transactions. */
  nonTransactionRows: number[];
  credits: Totals;
  debits: Totals;
  periodFrom: string | null;
  periodTo: string | null;
  openingBalanceKobo: bigint | null;
  closingBalanceKobo: bigint | null;
  /** ok: opening + credits − debits = closing; failed: it doesn't; none: no balances to check. */
  balanceCheck: "ok" | "failed" | "none";
}

export type ParseOutcome =
  { ok: true; statement: ParsedStatement } | { ok: false; message: string };

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function pad(n: number, width = 2): string {
  return String(n).padStart(width, "0");
}

function isoDate(year: number, month: number, day: number): string | null {
  if (year < 2000 || year > 2099 || month < 1 || month > 12 || day < 1) return null;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > last) return null;
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

/** Days from 1899-12-30 (Excel's 1900 date system, past its 1900 leap-year bug). */
function excelSerialDate(stored: string): string | null {
  const match = /^([0-9]{5})(\.[0-9]+)?$/.exec(stored.trim());
  if (!match) return null;
  const serial = Number(match[1]);
  if (serial < 36526 || serial > 73050) return null; // 2000-01-01 to 2099-12-31
  const at = new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000);
  return isoDate(at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate());
}

/**
 * A statement date as `YYYY-MM-DD`, or null. Accepts `2026-10-30`, `30/10/2026` (or with `-`,
 * `.` or spaces; day first unless the format says month first), `30-Oct-2026`, `30 Oct 2026`,
 * `30 October 2026`, any of these followed by a time, and an Excel serial date in a number cell.
 */
export function parseStatementDate(
  text: string,
  order: DateOrder,
  numberCell = false,
): string | null {
  if (numberCell) return excelSerialDate(text);
  const value = text
    .trim()
    .replace(/[ T][0-9]{1,2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?(\s?[AaPp][Mm])?$/, "")
    .trim();
  let match = /^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})$/.exec(value);
  if (match) return isoDate(Number(match[1]), Number(match[2]), Number(match[3]));
  match = /^([0-9]{1,2})[/.\- ]([0-9]{1,2})[/.\- ]([0-9]{4})$/.exec(value);
  if (match) {
    const a = Number(match[1]);
    const b = Number(match[2]);
    const year = Number(match[3]);
    return order === "dmy" ? isoDate(year, b, a) : isoDate(year, a, b);
  }
  match = /^([0-9]{1,2})[/.\- ]?([A-Za-z]{3,9})[/.\-, ]*([0-9]{4})$/.exec(value);
  if (match) {
    const name = (match[2] ?? "").toLowerCase();
    const month = MONTHS[name] ?? MONTHS[name.slice(0, 3)];
    const full = [
      "january",
      "february",
      "march",
      "april",
      "may",
      "june",
      "july",
      "august",
      "september",
      "october",
      "november",
      "december",
    ];
    // A month name is its first three letters, "sept", or the whole name.
    if (!month || !(name.length === 3 || name === "sept" || full[month - 1] === name)) {
      return null;
    }
    return isoDate(Number(match[3]), month, Number(match[1]));
  }
  return null;
}

/** Control characters become spaces; the text is otherwise exactly as in the file. */
export function cleanNarration(cell: string): string {
  return cell
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .trim()
    .slice(0, MAX_NARRATION_LENGTH);
}

/** Zero and the usual placeholders mean "nothing in this column" in a credit or debit column. */
function isBlankAmount(cell: string): boolean {
  const t = cell.trim();
  return t === "" || t === "-" || /^0+(\.0{1,2})?$/.test(t);
}

function amountOf(cell: string, numberCell: boolean): StatementAmountResult {
  return numberCell ? parseXlsxNumberAmount(cell) : parseStatementAmount(cell);
}

function amountMessage(
  result: Extract<StatementAmountResult, { ok: false }>,
  row: number,
  column: string,
): string {
  if (result.problem === "inexact") {
    return `Amount in row ${row}, column ${column} isn't exact: export as text or CSV.`;
  }
  if (result.problem === "range") {
    return `Amount in row ${row}, column ${column} is larger than any statement amount we accept.`;
  }
  return `Amount in row ${row}, column ${column} isn't a plain amount like 1,234.56.`;
}

function signed(line: Pick<ParsedLine, "direction" | "amountKobo">): bigint {
  return line.direction === "credit" ? line.amountKobo : -line.amountKobo;
}

/**
 * The last four digits of every 10-digit number (a NUBAN) in the rows above `beforeRow`, such as
 * "Account Number: 0123454410". The server passes the row of the first transaction it read, so
 * the title rows are scanned whichever row was named as the header (security review L3). Only the
 * last four leave this function.
 */
export function accountNumberEndings(
  rows: readonly (readonly string[])[],
  beforeRow: number,
): string[] {
  const endings = new Set<string>();
  for (const row of rows.slice(0, Math.max(0, beforeRow - 1))) {
    for (const cell of row) {
      for (const match of cell.matchAll(/(?<![0-9])[0-9]{10}(?![0-9])/g)) {
        endings.add(match[0].slice(-4));
      }
    }
  }
  return [...endings];
}

/**
 * Reads the rows below the header with a column map. `numeric[r][c]` (Excel only) says which
 * cells were number cells; their amounts must be exact and their dates may be serial numbers.
 */
export function parseStatementRows(
  rows: readonly (readonly string[])[],
  map: StatementColumnMap,
  numeric?: readonly (readonly boolean[])[],
): ParseOutcome {
  if (rows.length < map.headerRow) {
    return { ok: false, message: `The file has no row ${map.headerRow} for the column titles.` };
  }
  // Columns are named by letter only: refusals are stored with the import (and admin reads
  // them), and a header row named by mistake could hold a narration (security review M1).
  const titleOf = (index: number) => columnLetter(index);

  const lines: ParsedLine[] = [];
  const refused: RowProblem[] = [];
  let refusedCount = 0;
  const nonTransactionRows: number[] = [];
  const refuse = (row: number, column: string | null, message: string) => {
    refusedCount += 1;
    if (refused.length < MAX_REFUSED_KEPT) refused.push({ row, column, message });
  };

  for (let r = map.headerRow; r < rows.length; r += 1) {
    const cells = rows[r] ?? [];
    const rowNumber = r + 1;
    const cell = (index: number) => cells[index] ?? "";
    const isNumber = (index: number) => numeric?.[r]?.[index] === true;
    if (cells.every((c) => c.trim() === "")) continue;

    const amountCells =
      map.amount.mode === "split"
        ? [map.amount.creditColumn, map.amount.debitColumn]
        : [map.amount.amountColumn];
    const dateText = cell(map.dateColumn);
    if (dateText.trim() === "" && amountCells.every((i) => isBlankAmount(cell(i)))) {
      nonTransactionRows.push(rowNumber);
      continue;
    }

    const valueDate = parseStatementDate(dateText, map.dateOrder, isNumber(map.dateColumn));
    if (!valueDate) {
      refuse(
        rowNumber,
        titleOf(map.dateColumn),
        dateText.trim() === ""
          ? `Row ${rowNumber} has an amount but no date.`
          : `Date in row ${rowNumber} isn't a date we read, like 30/10/2026 or 30-Oct-2026.`,
      );
      continue;
    }

    let direction: Direction;
    let amountKobo: bigint;
    if (map.amount.mode === "split") {
      const credit = cell(map.amount.creditColumn);
      const debit = cell(map.amount.debitColumn);
      // A cell that reads as zero ("-0.00", "(0.00)") is as empty as "" (money review M3).
      const filled = (text: string, index: number) => {
        if (isBlankAmount(text)) return false;
        const read = amountOf(text, isNumber(index));
        return !(read.ok && read.kobo === 0n);
      };
      const hasCredit = filled(credit, map.amount.creditColumn);
      const hasDebit = filled(debit, map.amount.debitColumn);
      if (hasCredit === hasDebit) {
        refuse(
          rowNumber,
          null,
          hasCredit
            ? `Row ${rowNumber} has both a credit and a debit.`
            : `Row ${rowNumber} has a date but no credit or debit.`,
        );
        continue;
      }
      const index = hasCredit ? map.amount.creditColumn : map.amount.debitColumn;
      const parsed = amountOf(hasCredit ? credit : debit, isNumber(index));
      if (!parsed.ok) {
        refuse(rowNumber, titleOf(index), amountMessage(parsed, rowNumber, titleOf(index)));
        continue;
      }
      if (parsed.kobo < 0n) {
        refuse(
          rowNumber,
          titleOf(index),
          `Row ${rowNumber} has a negative amount in ${titleOf(index)}. Map the money as one signed amount instead.`,
        );
        continue;
      }
      direction = hasCredit ? "credit" : "debit";
      amountKobo = parsed.kobo;
    } else {
      const index = map.amount.amountColumn;
      const parsed = amountOf(cell(index), isNumber(index));
      if (!parsed.ok) {
        refuse(rowNumber, titleOf(index), amountMessage(parsed, rowNumber, titleOf(index)));
        continue;
      }
      if (parsed.kobo === 0n) {
        refuse(rowNumber, titleOf(index), `Row ${rowNumber} has an amount of zero.`);
        continue;
      }
      if (map.amount.mode === "signed") {
        // Most banks show credits positive; some export from their own side (money review M5).
        const creditPositive = (map.amount.creditSign ?? "positive") === "positive";
        direction = parsed.kobo > 0n === creditPositive ? "credit" : "debit";
        amountKobo = parsed.kobo > 0n ? parsed.kobo : -parsed.kobo;
      } else {
        if (parsed.kobo < 0n) {
          refuse(
            rowNumber,
            titleOf(index),
            `Row ${rowNumber} has a negative amount and a DR/CR column. Use one or the other.`,
          );
          continue;
        }
        const mark = cell(map.amount.drcrColumn).trim().toUpperCase();
        if (["CR", "C", "CREDIT"].includes(mark)) direction = "credit";
        else if (["DR", "D", "DEBIT"].includes(mark)) direction = "debit";
        else {
          refuse(
            rowNumber,
            titleOf(map.amount.drcrColumn),
            `Row ${rowNumber} isn't marked DR or CR.`,
          );
          continue;
        }
        amountKobo = parsed.kobo;
      }
    }

    let balanceKobo: bigint | null = null;
    if (map.balanceColumn !== null && cell(map.balanceColumn).trim() !== "") {
      const parsed = amountOf(cell(map.balanceColumn), isNumber(map.balanceColumn));
      if (!parsed.ok) {
        const title = titleOf(map.balanceColumn);
        refuse(rowNumber, title, amountMessage(parsed, rowNumber, title));
        continue;
      }
      balanceKobo = parsed.kobo;
    }

    let bankReference: string | null = null;
    if (map.referenceColumn !== null) {
      const ref = cell(map.referenceColumn)
        .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
        .trim();
      if (ref.length > MAX_REFERENCE_LENGTH) {
        refuse(
          rowNumber,
          titleOf(map.referenceColumn),
          `Reference in row ${rowNumber} is longer than ${MAX_REFERENCE_LENGTH} characters.`,
        );
        continue;
      }
      bankReference = ref === "" ? null : ref;
    }

    lines.push({
      row: rowNumber,
      valueDate,
      narration: cleanNarration(cell(map.narrationColumn)),
      direction,
      amountKobo,
      balanceKobo,
      bankReference,
    });
    if (lines.length > MAX_STATEMENT_LINES) {
      return {
        ok: false,
        message: `The file has more than ${MAX_STATEMENT_LINES.toLocaleString("en-NG")} lines. Export a shorter period and import each part.`,
      };
    }
  }

  const credits: Totals = { count: 0, totalKobo: 0n };
  const debits: Totals = { count: 0, totalKobo: 0n };
  let periodFrom: string | null = null;
  let periodTo: string | null = null;
  for (const line of lines) {
    const t = line.direction === "credit" ? credits : debits;
    t.count += 1;
    t.totalKobo += line.amountKobo;
    if (periodFrom === null || line.valueDate < periodFrom) periodFrom = line.valueDate;
    if (periodTo === null || line.valueDate > periodTo) periodTo = line.valueDate;
  }

  // Opening and closing balances, when every line has one (money review M2 and L4). The file
  // runs oldest first or newest first: the order whose running balance follows from line to line
  // wins, else the one the dates say. The check passes only when every line follows from the one
  // before and no row was refused (a refused row at either end would otherwise go unseen).
  let openingBalanceKobo: bigint | null = null;
  let closingBalanceKobo: bigint | null = null;
  let balanceCheck: ParsedStatement["balanceCheck"] = "none";
  if (lines.length > 0 && lines.every((l) => l.balanceKobo !== null)) {
    const continuous = (order: readonly ParsedLine[]) =>
      order.every(
        (line, i) => i === 0 || order[i - 1]!.balanceKobo! + signed(line) === line.balanceKobo,
      );
    const forward = lines;
    const backward = [...lines].reverse();
    const first = lines[0]!;
    const last = lines[lines.length - 1]!;
    const byDates = first.valueDate > last.valueDate ? backward : forward;
    const order = continuous(forward) ? forward : continuous(backward) ? backward : byDates;
    const oldest = order[0]!;
    const newest = order[order.length - 1]!;
    openingBalanceKobo = oldest.balanceKobo! - signed(oldest);
    closingBalanceKobo = newest.balanceKobo!;
    balanceCheck =
      refusedCount === 0 &&
      continuous(order) &&
      openingBalanceKobo + credits.totalKobo - debits.totalKobo === closingBalanceKobo
        ? "ok"
        : "failed";
  }

  return {
    ok: true,
    statement: {
      lines,
      refused,
      refusedCount,
      nonTransactionRows,
      credits,
      debits,
      periodFrom,
      periodTo,
      openingBalanceKobo,
      closingBalanceKobo,
      balanceCheck,
    },
  };
}
