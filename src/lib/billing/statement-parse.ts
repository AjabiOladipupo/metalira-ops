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

/** Slice 6.4c: a bank charge is money out that is never matched to an invoice or a payout. */
export type LineKind = "transaction" | "bank_charge";
/**
 * Slice 6.4c: which part of its row a line is. A row is one line (`whole`), or, when the export
 * folds a charge into the settlement amount, the transaction (`main`) and its charge (`charge`).
 */
export type LinePart = "whole" | "main" | "charge";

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
  /** The time of day as written in the file (`HH:MM:SS`), when it has one. Not stored. */
  valueTime?: string;
  /** The balance before the line, for layouts that show it (slice 6.4b). Not stored. */
  balanceBeforeKobo?: bigint | null;
  /** Slice 6.4c: `transaction` when left out. */
  kind?: LineKind;
  /** Slice 6.4c: `whole` when left out. */
  part?: LinePart;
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
  /** Every debit line, bank charge lines included. */
  debits: Totals;
  /** Slice 6.4c: the bank charge lines (debits, counted in `debits` too). */
  charges: Totals;
  periodFrom: string | null;
  periodTo: string | null;
  openingBalanceKobo: bigint | null;
  closingBalanceKobo: bigint | null;
  /** ok: opening + credits − debits = closing; failed: it doesn't; none: no balances to check. */
  balanceCheck: "ok" | "failed" | "none";
  /**
   * running: one running balance, each line following from the one before. before_after (slice
   * 6.4b): a balance before and after on every row, each row checked on its own.
   */
  balanceMode: "running" | "before_after";
  /**
   * before_after only: rows whose balance before − debit + credit isn't their balance after. A
   * row split into a transaction and its charge is checked as the row in the file.
   */
  balanceFailedRows: number[];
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

export interface StatementDateTime {
  date: string;
  /** `HH:MM:SS` when the cell has a time of day. */
  time: string | null;
}

/**
 * Days from 1899-12-30 (Excel's 1900 date system, past its 1900 leap-year bug), with the time of
 * day from the fraction rounded to the second. Excel stores wall-clock time with no time zone; a
 * Nigerian bank's export is Lagos time (Africa/Lagos, UTC+1, no daylight saving), so the date is
 * read as written, never shifted.
 */
function excelSerialDateTime(stored: string): StatementDateTime | null {
  const match = /^([0-9]{5})(\.[0-9]{1,20})?$/.exec(stored.trim());
  if (!match) return null;
  const day = Number(match[1]);
  let seconds = 0;
  if (match[2]) {
    // Time of day only, never money: a float is fine here.
    // The date is the whole part alone; a time a hair before midnight stays 23:59:59.
    seconds = Math.min(Math.round(Number(`0${match[2]}`) * 86_400), 86_399);
  }
  if (day < 36526 || day > 73050) return null; // 2000-01-01 to 2099-12-31
  const at = new Date(Date.UTC(1899, 11, 30) + day * 86_400_000);
  const date = isoDate(at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate());
  if (!date) return null;
  if (!match[2]) return { date, time: null };
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return { date, time: `${pad(h)}:${pad(m)}:${pad(seconds % 60)}` };
}

const TIME_SUFFIX = /[ T]([0-9]{1,2}):([0-9]{2})(?::([0-9]{2})(?:\.[0-9]+)?)?(?:\s?([AaPp])[Mm])?$/;

/** The time of day at the end of a date text, or null when there is none or it isn't a time. */
function timeOfText(text: string): string | null {
  const match = TIME_SUFFIX.exec(text.trim());
  if (!match) return null;
  let h = Number(match[1]);
  const m = Number(match[2]);
  const sec = Number(match[3] ?? "0");
  const half = match[4]?.toLowerCase();
  if (half) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (half === "p" ? 12 : 0);
  }
  if (h > 23 || m > 59 || sec > 59) return null;
  return `${pad(h)}:${pad(m)}:${pad(sec)}`;
}

/** A statement date and, when the cell has one, its time of day. */
export function parseStatementDateTime(
  text: string,
  order: DateOrder,
  numberCell = false,
): StatementDateTime | null {
  if (numberCell) return excelSerialDateTime(text);
  const date = parseStatementDate(text, order);
  return date ? { date, time: timeOfText(text) } : null;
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
  if (numberCell) return excelSerialDateTime(text)?.date ?? null;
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

/**
 * The narration of a bank charge line split from its row (slice 6.4c): "Bank charge" and the
 * row's reference, or the row's narration when it has no reference (so two charges of one day
 * aren't held as duplicates of each other).
 */
export function chargeNarration(reference: string | null, rowNarration: string): string {
  return reference
    ? `Bank charge ${reference}`
    : `Bank charge: ${rowNarration}`.slice(0, MAX_NARRATION_LENGTH);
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

    const when = parseStatementDateTime(dateText, map.dateOrder, isNumber(map.dateColumn));
    if (!when) {
      refuse(
        rowNumber,
        titleOf(map.dateColumn),
        dateText.trim() === ""
          ? `Row ${rowNumber} has an amount but no date.`
          : `Date in row ${rowNumber} isn't a date we read, like 30/10/2026 or 30-Oct-2026.`,
      );
      continue;
    }
    const valueDate = when.date;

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

    let balanceBeforeKobo: bigint | null = null;
    const beforeColumn = map.balanceBeforeColumn ?? null;
    if (beforeColumn !== null && cell(beforeColumn).trim() !== "") {
      const parsed = amountOf(cell(beforeColumn), isNumber(beforeColumn));
      if (!parsed.ok) {
        const title = titleOf(beforeColumn);
        refuse(rowNumber, title, amountMessage(parsed, rowNumber, title));
        continue;
      }
      balanceBeforeKobo = parsed.kobo;
    }
    // A row whose balance didn't move never happened: a failed or reversed transaction that
    // still shows its amount (money review M2). Refused, so it can never be matched.
    if (balanceBeforeKobo !== null && balanceKobo !== null && balanceBeforeKobo === balanceKobo) {
      refuse(
        rowNumber,
        null,
        `Row ${rowNumber} has an amount but the same balance before and after, so it didn't go through.`,
      );
      continue;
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

    const narration = cleanNarration(cell(map.narrationColumn));
    const time = when.time ? { valueTime: when.time } : {};
    const withBefore = (before: bigint | null) =>
      beforeColumn !== null ? { balanceBeforeKobo: before } : {};

    // Slice 6.4c: a charge folded into the settlement amount becomes a line of its own, so the
    // transaction keeps its own amount for matching.
    let chargeKobo = 0n;
    let transactionKobo = amountKobo;
    const chargeColumn = map.chargeColumn ?? null;
    const transactionColumn = map.transactionAmountColumn ?? null;
    if (chargeColumn !== null && transactionColumn !== null) {
      if (!isBlankAmount(cell(chargeColumn))) {
        const charge = amountOf(cell(chargeColumn), isNumber(chargeColumn));
        if (!charge.ok) {
          const title = titleOf(chargeColumn);
          refuse(rowNumber, title, amountMessage(charge, rowNumber, title));
          continue;
        }
        if (charge.kobo < 0n) {
          const title = titleOf(chargeColumn);
          refuse(rowNumber, title, `Row ${rowNumber} has a negative charge in ${title}.`);
          continue;
        }
        chargeKobo = charge.kobo;
      }
      // The amount is checked against the settlement whenever it is shown, charge or not.
      if (chargeKobo > 0n || !isBlankAmount(cell(transactionColumn))) {
        const title = titleOf(transactionColumn);
        const read = isBlankAmount(cell(transactionColumn))
          ? ({ ok: true, kobo: 0n } as const)
          : amountOf(cell(transactionColumn), isNumber(transactionColumn));
        if (!read.ok) {
          refuse(rowNumber, title, amountMessage(read, rowNumber, title));
          continue;
        }
        // Debit: settlement = amount + charge. Credit: settlement = amount − charge.
        const settlement = direction === "debit" ? read.kobo + chargeKobo : read.kobo - chargeKobo;
        if (read.kobo < 0n || settlement !== amountKobo) {
          refuse(
            rowNumber,
            title,
            `Row ${rowNumber}'s transaction amount and charge don't add up to its settlement ${direction}.`,
          );
          continue;
        }
        transactionKobo = read.kobo;
      }
    }

    if (chargeKobo === 0n || transactionKobo === 0n) {
      // One line; a debit that is all charge (amount 0) is a bank charge.
      lines.push({
        row: rowNumber,
        valueDate,
        narration,
        direction,
        amountKobo,
        balanceKobo,
        bankReference,
        ...time,
        ...withBefore(balanceBeforeKobo),
        ...(chargeKobo > 0n ? { kind: "bank_charge" as const } : {}),
      });
    } else {
      // The transaction, then its charge. The balances run on inside the row: before → before
      // ∓ amount → after, so the transaction's balance after is the row's after + the charge.
      const between = balanceKobo === null ? null : balanceKobo + chargeKobo;
      lines.push(
        {
          row: rowNumber,
          valueDate,
          narration,
          direction,
          amountKobo: transactionKobo,
          balanceKobo: between,
          bankReference,
          ...time,
          ...withBefore(balanceBeforeKobo),
          kind: "transaction",
          part: "main",
        },
        {
          row: rowNumber,
          valueDate,
          narration: chargeNarration(bankReference, narration),
          direction: "debit",
          amountKobo: chargeKobo,
          balanceKobo,
          bankReference,
          ...time,
          ...withBefore(between),
          kind: "bank_charge",
          part: "charge",
        },
      );
    }
    if (lines.length > MAX_STATEMENT_LINES) {
      return {
        ok: false,
        message: `The file has more than ${MAX_STATEMENT_LINES.toLocaleString("en-NG")} lines. Export a shorter period and import each part.`,
      };
    }
  }

  const credits: Totals = { count: 0, totalKobo: 0n };
  const debits: Totals = { count: 0, totalKobo: 0n };
  const charges: Totals = { count: 0, totalKobo: 0n };
  let periodFrom: string | null = null;
  let periodTo: string | null = null;
  for (const line of lines) {
    const t = line.direction === "credit" ? credits : debits;
    t.count += 1;
    t.totalKobo += line.amountKobo;
    if (line.kind === "bank_charge") {
      charges.count += 1;
      charges.totalKobo += line.amountKobo;
    }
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
  const balanceMode: ParsedStatement["balanceMode"] =
    (map.balanceBeforeColumn ?? null) === null ? "running" : "before_after";
  let balanceFailedRows: number[] = [];
  if (balanceMode === "before_after") {
    const missing = lines.filter((l) => l.balanceKobo === null || l.balanceBeforeKobo == null);
    if (missing.length > 0 && missing.length < lines.length) {
      // Some rows show both balances and some don't: the check fails, naming them (money
      // review L3), rather than quietly checking nothing.
      balanceFailedRows = [...new Set(missing.map((l) => l.row))];
      balanceCheck = "failed";
    } else if (
      lines.length > 0 &&
      lines.every((l) => l.balanceKobo !== null && l.balanceKobo !== undefined) &&
      lines.every((l) => l.balanceBeforeKobo !== null && l.balanceBeforeKobo !== undefined)
    ) {
      // Slice 6.4b: each row on its own, exact to the kobo. Rows sharing a time can come out of
      // order, so the rows aren't required to follow each other in the file.
      // A split row's charge line holds by construction (its balance before is the row's after
      // + the charge); its transaction line holds exactly when the row in the file does
      // (before − settlement debit + settlement credit = after).
      balanceFailedRows = [
        ...new Set(
          lines.filter((l) => l.balanceBeforeKobo! + signed(l) !== l.balanceKobo).map((l) => l.row),
        ),
      ];
      const ends = chainEnds(lines) ?? endsByTime(lines);
      openingBalanceKobo = ends.opening;
      closingBalanceKobo = ends.closing;
      balanceCheck =
        refusedCount === 0 &&
        balanceFailedRows.length === 0 &&
        openingBalanceKobo + credits.totalKobo - debits.totalKobo === closingBalanceKobo
          ? "ok"
          : "failed";
    }
  } else if (lines.length > 0 && lines.every((l) => l.balanceKobo !== null)) {
    const continuous = (order: readonly ParsedLine[]) =>
      order.every(
        (line, i) => i === 0 || order[i - 1]!.balanceKobo! + signed(line) === line.balanceKobo,
      );
    const forward = lines;
    // Newest first: the rows reversed, a split row's transaction still before its charge.
    const backward = reverseRows(lines);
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
      charges,
      periodFrom,
      periodTo,
      openingBalanceKobo,
      closingBalanceKobo,
      balanceCheck,
      balanceMode,
      balanceFailedRows: balanceFailedRows.slice(0, MAX_REFUSED_KEPT),
    },
  };
}

/** The lines with their rows in reverse order, each row's lines kept in their own order. */
function reverseRows(lines: readonly ParsedLine[]): ParsedLine[] {
  const rows: ParsedLine[][] = [];
  for (const line of lines) {
    const last = rows[rows.length - 1];
    if (last && last[0]!.row === line.row) last.push(line);
    else rows.push([line]);
  }
  return rows.reverse().flat();
}

const timestampOf = (line: ParsedLine) => `${line.valueDate} ${line.valueTime ?? ""}`;

/**
 * The balance before the oldest line and after the newest, by date and time of day. Among lines
 * sharing the oldest (or newest) time, the one whose balance before (after) follows from none of
 * the others (leads to none of the others); the first (last) in the file when that isn't one line.
 */
function endsByTime(lines: readonly ParsedLine[]): { opening: bigint; closing: bigint } {
  let first = timestampOf(lines[0]!);
  let last = first;
  for (const line of lines) {
    const at = timestampOf(line);
    if (at < first) first = at;
    if (at > last) last = at;
  }
  const oldest = lines.filter((l) => timestampOf(l) === first);
  const newest = lines.filter((l) => timestampOf(l) === last);
  const oldestAfters = new Set(oldest.map((l) => l.balanceKobo));
  const newestBefores = new Set(newest.map((l) => l.balanceBeforeKobo));
  const starts = oldest.filter((l) => !oldestAfters.has(l.balanceBeforeKobo!));
  const finishes = newest.filter((l) => !newestBefores.has(l.balanceKobo));
  const opening = (starts.length === 1 ? starts[0]! : oldest[0]!).balanceBeforeKobo!;
  const closing = (finishes.length === 1 ? finishes[0]! : newest[newest.length - 1]!).balanceKobo!;
  return { opening, closing };
}

/**
 * The opening and closing balances of rows that each carry a balance before and after, whatever
 * order they sit in (slice 6.4b). When the rows form one unbroken run, every balance after but
 * the last is some row's balance before; so the one balance before that is no row's balance
 * after is the opening, and the one balance after that is no row's balance before is the
 * closing. Null when that isn't exactly one of each (a gap in the run, or a run that ends at the
 * balance it began with); the caller then takes the oldest and newest rows by time.
 */
function chainEnds(lines: readonly ParsedLine[]): { opening: bigint; closing: bigint } | null {
  const count = new Map<bigint, number>();
  for (const line of lines) {
    const before = line.balanceBeforeKobo!;
    const after = line.balanceKobo!;
    count.set(before, (count.get(before) ?? 0) + 1);
    count.set(after, (count.get(after) ?? 0) - 1);
  }
  const starts: bigint[] = [];
  const finishes: bigint[] = [];
  for (const [balance, n] of count) {
    if (n === 1) starts.push(balance);
    else if (n === -1) finishes.push(balance);
    else if (n !== 0) return null;
  }
  if (starts.length !== 1 || finishes.length !== 1) return null;
  return { opening: starts[0]!, closing: finishes[0]! };
}

/** One line as the database functions take it: amounts as digit strings, never numbers. */
export interface StatementLinePayload {
  position: number;
  part: LinePart;
  kind: LineKind;
  value_date: string;
  narration: string;
  direction: Direction;
  amount_kobo: string;
  balance_kobo: string | null;
  bank_reference: string | null;
}

/** The lines for `preview_statement_import` and `record_statement_import`. */
export function statementLinesPayload(statement: ParsedStatement): StatementLinePayload[] {
  return statement.lines.map((line) => ({
    position: line.row,
    part: line.part ?? "whole",
    kind: line.kind ?? "transaction",
    value_date: line.valueDate,
    narration: line.narration,
    direction: line.direction,
    amount_kobo: line.amountKobo.toString(),
    balance_kobo: line.balanceKobo === null ? null : line.balanceKobo.toString(),
    bank_reference: line.bankReference,
  }));
}
