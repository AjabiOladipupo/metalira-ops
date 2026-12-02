/**
 * Slice 6.4 fixtures (docs/PHASE_6.md "Fixtures"): generic-october-2026.csv and .xlsx read to
 * the same lines, exact to the kobo, as generic-october-2026.expected.json says, with the mapping
 * guessed from the titles; the overlap file reads its five lines. The file checks refuse what
 * isn't CSV or XLSX.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { checkChosenStatement, checkStatementBytes } from "@/lib/billing/statement-files";
import { hashStatementLines } from "@/lib/billing/statement-dedupe";
import { statementColumnMapSchema } from "@/lib/billing/statement-format";
import { accountNumberEndings, parseStatementRows } from "@/lib/billing/statement-parse";
import { suggestFormat } from "@/server/business/collections/statement-formats";
import { decodeCsvBytes, parseCsv } from "@/server/people/import/csv";
import { readXlsxRows } from "@/server/people/import/xlsx";

const dir = (name: string) =>
  fileURLToPath(new URL(`../../../fixtures/statements/${name}`, import.meta.url));

interface ExpectedLine {
  row: number;
  value_date: string;
  narration: string;
  direction: "credit" | "debit";
  amount_kobo: string;
  balance_kobo: string | null;
  bank_reference: string | null;
  occurrence: number;
}
const expected = JSON.parse(readFileSync(dir("generic-october-2026.expected.json"), "utf8")) as {
  column_map: unknown;
  summary: Record<string, unknown>;
  lines: ExpectedLine[];
  overlap_november_2026: { lines_read: number };
};

function csvRows(name: string): string[][] {
  const parsed = parseCsv(decodeCsvBytes(readFileSync(dir(name))));
  if (!parsed.ok) throw new Error("fixture did not parse");
  return parsed.rows;
}

const asExpected = (s: ReturnType<typeof parse>) =>
  hashStatementLines("00000000-0000-4000-8000-000000004410", s.lines).map((l) => ({
    row: l.row,
    value_date: l.valueDate,
    narration: l.narration,
    direction: l.direction,
    amount_kobo: l.amountKobo.toString(),
    balance_kobo: l.balanceKobo?.toString() ?? null,
    bank_reference: l.bankReference,
    occurrence: l.occurrence,
  }));

function parse(rows: string[][], numeric?: boolean[][]) {
  const map = statementColumnMapSchema.parse(expected.column_map);
  const out = parseStatementRows(rows, map, numeric);
  if (!out.ok) throw new Error(out.message);
  return out.statement;
}

const pick = (lines: ExpectedLine[]) =>
  lines.map((l) => ({
    row: l.row,
    value_date: l.value_date,
    narration: l.narration,
    direction: l.direction,
    amount_kobo: l.amount_kobo,
    balance_kobo: l.balance_kobo,
    bank_reference: l.bank_reference,
    occurrence: l.occurrence,
  }));

describe("generic-october-2026", () => {
  it("guesses the expected column map from the CSV's titles", () => {
    const suggestion = suggestFormat(csvRows("generic-october-2026.csv"));
    expect(suggestion.kind).toBe("generic");
    expect(suggestion.columnMap).toEqual(expected.column_map);
  });

  it("reads every CSV line exactly to the kobo, with the summary", () => {
    const rows = csvRows("generic-october-2026.csv");
    const s = parse(rows);
    expect(asExpected(s)).toEqual(pick(expected.lines));
    expect({
      lines_read: s.lines.length,
      credit_count: s.credits.count,
      credit_total_kobo: s.credits.totalKobo.toString(),
      debit_count: s.debits.count,
      debit_total_kobo: s.debits.totalKobo.toString(),
      period_from: s.periodFrom,
      period_to: s.periodTo,
      opening_balance_kobo: s.openingBalanceKobo?.toString(),
      closing_balance_kobo: s.closingBalanceKobo?.toString(),
      balance_check: s.balanceCheck,
      non_transaction_rows: s.nonTransactionRows,
      refused: s.refusedCount,
    }).toEqual(expected.summary);
    expect(accountNumberEndings(rows, 6)).toEqual(["4410"]);
  });

  it("reads the same lines from the XLSX (number cells and date cells)", async () => {
    const read = await readXlsxRows(readFileSync(dir("generic-october-2026.xlsx")));
    if (!read.ok) throw new Error(read.reason);
    expect(suggestFormat(read.rows).columnMap).toEqual(expected.column_map);
    const s = parse(read.rows, read.numeric);
    expect(asExpected(s)).toEqual(pick(expected.lines));
    expect(s.balanceCheck).toBe("ok");
    expect(s.refusedCount).toBe(0);
  });

  it("reads the overlap file's five lines", () => {
    const s = parse(csvRows("overlap-november-2026.csv"));
    expect(s.lines).toHaveLength(expected.overlap_november_2026.lines_read);
    expect(s.balanceCheck).toBe("failed");
  });
});

describe("statement file checks", () => {
  it("takes CSV and XLSX up to 10 MB by name and size in the browser", () => {
    expect(checkChosenStatement({ name: "oct.CSV", size: 10 })).toEqual({ ok: true });
    expect(checkChosenStatement({ name: "oct.xlsx", size: 10 * 1024 * 1024 })).toEqual({
      ok: true,
    });
    expect(checkChosenStatement({ name: "oct.pdf", size: 10 }).ok).toBe(false);
    expect(checkChosenStatement({ name: "oct.xls", size: 10 }).ok).toBe(false);
    expect(checkChosenStatement({ name: "oct.csv", size: 0 }).ok).toBe(false);
    expect(checkChosenStatement({ name: "oct.csv", size: 10 * 1024 * 1024 + 1 }).ok).toBe(false);
  });

  it("checks the uploaded bytes by their magic bytes on the server", () => {
    const csv = readFileSync(dir("generic-october-2026.csv"));
    const xlsx = readFileSync(dir("generic-october-2026.xlsx"));
    const pdf = Buffer.from("%PDF-1.4\n");
    const ole = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1]);
    expect(checkStatementBytes(csv, "csv")).toEqual({ ok: true });
    expect(checkStatementBytes(xlsx, "xlsx")).toEqual({ ok: true });
    expect(checkStatementBytes(csv, "xlsx").ok).toBe(false);
    expect(checkStatementBytes(xlsx, "csv").ok).toBe(false);
    expect(checkStatementBytes(pdf, "csv").ok).toBe(false);
    expect(checkStatementBytes(ole, "csv").ok).toBe(false);
    expect(checkStatementBytes(Buffer.from("a,b\u0000"), "csv").ok).toBe(false);
    expect(checkStatementBytes(new Uint8Array(0), "csv").ok).toBe(false);
  });
});
