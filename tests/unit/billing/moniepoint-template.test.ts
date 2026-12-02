/**
 * Slice 6.4b: the Moniepoint business account template and the XLSX reader fix.
 * - moniepoint-business-sample.xlsx is written with data descriptors (flag bit 3, sizes also in
 *   the local headers), as the bank's export is: the parser's streaming unzipper refuses it, the
 *   reader reads it through the central directory.
 * - The template recognises it and every line reads exactly as the expected file says (worked
 *   out by the generator from the transactions, not by the parser), to the kobo.
 * - The balances are checked per row (before − debit + credit = after): rows sharing a second sit
 *   out of order, so the running-balance check alone would fail the file.
 * - The file's own account summary is checked as warnings.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { readSheet } from "read-excel-file/node";
import { describe, expect, it } from "vitest";

import { hashStatementLines } from "@/lib/billing/statement-dedupe";
import { statementColumnMapSchema, type StatementColumnMap } from "@/lib/billing/statement-format";
import { accountNumberEndings, parseStatementRows } from "@/lib/billing/statement-parse";
import { formatNaira } from "@/lib/money";
import { suggestFormat, templateById } from "@/server/business/collections/statement-formats";
import { readXlsxRows } from "@/server/people/import/xlsx";

const path = (name: string) =>
  fileURLToPath(new URL(`../../../fixtures/statements/${name}`, import.meta.url));
const SAMPLE = readFileSync(path("moniepoint-business-sample.xlsx"));
const OVERLAP = readFileSync(path("moniepoint-business-overlap.xlsx"));

interface ExpectedLine {
  row: number;
  value_date: string;
  value_time: string;
  narration: string;
  direction: "credit" | "debit";
  amount_kobo: string;
  balance_kobo: string;
  balance_before_kobo: string;
  bank_reference: string;
  occurrence: number;
}
const expected = JSON.parse(
  readFileSync(path("moniepoint-business-sample.expected.json"), "utf8"),
) as {
  template_id: string;
  account_number_last4: string;
  summary: {
    lines_read: number;
    credit_count: number;
    credit_total_kobo: string;
    debit_count: number;
    debit_total_kobo: string;
    period_from: string;
    period_to: string;
    opening_balance_kobo: string;
    closing_balance_kobo: string;
    invoice_0412_credits: number;
  };
  lines: ExpectedLine[];
  overlap: { lines_read: number; opening_balance_kobo: string; closing_balance_kobo: string };
};

async function read(bytes: Uint8Array) {
  const result = await readXlsxRows(bytes, { keepTime: true });
  if (!result.ok) throw new Error(`unreadable: ${result.reason}`);
  return result;
}

function parse(rows: string[][], numeric: boolean[][], map: StatementColumnMap) {
  const out = parseStatementRows(rows, statementColumnMapSchema.parse(map), numeric);
  if (!out.ok) throw new Error(out.message);
  return out.statement;
}

/** Sets one cell's stored text in a copy of the rows. */
function withCell(rows: string[][], row: number, column: number, text: string): string[][] {
  return rows.map((r, i) => (i === row - 1 ? r.map((c, j) => (j === column ? text : c)) : r));
}

describe("moniepoint-business-sample.xlsx (data descriptors)", () => {
  it("is refused by the parser's own streaming unzipper, the bug 6.4b fixes", async () => {
    const error = await readSheet(Buffer.from(SAMPLE)).then(
      () => null,
      (e: unknown) => e as { code?: string; cause?: unknown },
    );
    expect(error?.code).toBe("INVALID_ZIP");
    expect(String(error?.cause)).toMatch(/invalid signature/i);
  });

  it("is read through the central directory, with numbers as their stored digits", async () => {
    const file = await read(SAMPLE);
    expect(file.rows[0]?.[0]).toBe("Account Statement");
    expect(file.rows[3]?.[2]).toBe("0004564410");
    expect(file.numeric[3]?.[2]).toBe(false);
    expect(file.numeric[8]?.[0]).toBe(true); // the date is a serial number
    expect(file.rows[8]?.[0]).toMatch(/^46[0-9]{3}\.[0-9]+$/);
  });

  it("is recognised by the Moniepoint template, and nothing else is", async () => {
    const file = await read(SAMPLE);
    const suggestion = suggestFormat(file.rows);
    expect(suggestion).toMatchObject({
      kind: "template",
      templateId: "moniepoint_business_v1",
      label: "Moniepoint business account (XLSX)",
    });
    expect(suggestion.columnMap).toMatchObject({
      headerRow: 8,
      dateColumn: 0,
      narrationColumn: 22,
      amount: { mode: "split", creditColumn: 14, debitColumn: 13 },
      balanceColumn: 16,
      balanceBeforeColumn: 15,
      referenceColumn: 8,
    });
    expect(statementColumnMapSchema.safeParse(suggestion.columnMap).success).toBe(true);

    const template = templateById("moniepoint_business_v1")!;
    // Moved columns or another title: not this layout.
    expect(template.detect(withCell(file.rows, 8, 13, "Debit"))).toBe(false);
    expect(template.detect(withCell(file.rows, 1, 0, "Statement of account"))).toBe(false);
    expect(template.columnMap(withCell(file.rows, 8, 15, "Balance"))).toBeNull();
  });

  it("reads every line exactly to the kobo, with its time, oldest first as in the file", async () => {
    const file = await read(SAMPLE);
    const map = suggestFormat(file.rows).columnMap!;
    const s = parse(file.rows, file.numeric, map);
    const hashed = hashStatementLines("00000000-0000-4000-8000-000000004410", s.lines);
    expect(
      hashed.map((l) => ({
        row: l.row,
        value_date: l.valueDate,
        value_time: l.valueTime,
        narration: l.narration,
        direction: l.direction,
        amount_kobo: l.amountKobo.toString(),
        balance_kobo: l.balanceKobo?.toString(),
        balance_before_kobo: l.balanceBeforeKobo?.toString(),
        bank_reference: l.bankReference,
        occurrence: l.occurrence,
      })),
    ).toEqual(expected.lines);
    expect(s.refusedCount).toBe(0);
    expect(s.credits).toEqual({
      count: expected.summary.credit_count,
      totalKobo: BigInt(expected.summary.credit_total_kobo),
    });
    expect(s.debits).toEqual({
      count: expected.summary.debit_count,
      totalKobo: BigInt(expected.summary.debit_total_kobo),
    });
    expect(s.periodFrom).toBe(expected.summary.period_from);
    expect(s.periodTo).toBe(expected.summary.period_to);
    expect(s.lines.filter((l) => l.narration.includes("INV-0412"))).toHaveLength(
      expected.summary.invoice_0412_credits,
    );
    // The empty last row is passed over; no row is a non-transaction.
    expect(s.nonTransactionRows).toEqual([]);
  });

  it("checks each row's own balances: ok although same-second rows sit out of order", async () => {
    const file = await read(SAMPLE);
    const map = suggestFormat(file.rows).columnMap!;
    const s = parse(file.rows, file.numeric, map);
    expect(s.balanceMode).toBe("before_after");
    expect(s.balanceFailedRows).toEqual([]);
    expect(s.balanceCheck).toBe("ok");
    expect(s.openingBalanceKobo).toBe(BigInt(expected.summary.opening_balance_kobo));
    expect(s.closingBalanceKobo).toBe(BigInt(expected.summary.closing_balance_kobo));
    // The first row in the file isn't the opening, nor the last the closing.
    expect(s.lines[0]!.balanceBeforeKobo).not.toBe(s.openingBalanceKobo);
    expect(s.lines[s.lines.length - 1]!.balanceKobo).not.toBe(s.closingBalanceKobo);

    // The same file read with the running-balance check alone fails: the 6.4 rule.
    const running = { ...map, balanceBeforeColumn: null };
    expect(parse(file.rows, file.numeric, running).balanceCheck).toBe("failed");
  });

  it("fails the check, naming the row, when one row's balances don't agree with its amount", async () => {
    const file = await read(SAMPLE);
    const map = suggestFormat(file.rows).columnMap!;
    // Row 20's balance after one kobo off.
    const after = BigInt(expected.lines.find((l) => l.row === 20)!.balance_kobo) - 1n;
    const rows = withCell(file.rows, 20, 16, (Number(after) / 100).toString());
    const s = parse(rows, file.numeric, map);
    expect(s.balanceFailedRows).toEqual([20]);
    expect(s.balanceCheck).toBe("failed");
    expect(s.lines).toHaveLength(30); // a warning, never a refusal
  });

  it("falls back to time order when the rows don't form one run, and fails the check", async () => {
    const file = await read(SAMPLE);
    const map = suggestFormat(file.rows).columnMap!;
    // Drop a line from the middle: a gap.
    const rows = file.rows.filter((_, i) => i !== 20 - 1);
    const numeric = file.numeric.filter((_, i) => i !== 20 - 1);
    const s = parse(rows, numeric, map);
    expect(s.balanceFailedRows).toEqual([]);
    expect(s.balanceCheck).toBe("failed");
    expect(s.openingBalanceKobo).toBe(BigInt(expected.summary.opening_balance_kobo));
  });

  it("shows the account number's last four from C4 for the account check", async () => {
    const file = await read(SAMPLE);
    expect(accountNumberEndings(file.rows, 9)).toEqual([expected.account_number_last4]);
  });

  it("checks the file's own account summary as warnings", async () => {
    const file = await read(SAMPLE);
    const template = templateById("moniepoint_business_v1")!;
    const map = suggestFormat(file.rows).columnMap!;
    const s = parse(file.rows, file.numeric, map);
    expect(template.checkSummary!(file.rows, file.numeric, s)).toEqual([]);

    const off = withCell(file.rows, 5, 23, "1.00");
    const numeric = file.numeric.map((r, i) =>
      i === 4 ? r.map((c, j) => (j === 23 ? true : c)) : r,
    );
    expect(template.checkSummary!(off, numeric, s)).toEqual([
      `The file's total debit is ₦1.00, but the lines read give ${formatNaira(
        BigInt(expected.summary.debit_total_kobo),
      )}.`,
    ]);
    const missing = withCell(file.rows, 3, 23, "");
    expect(template.checkSummary!(missing, file.numeric, s)).toEqual([
      "The file's opening balance isn't shown or isn't a plain amount, so it isn't checked.",
    ]);
  });
});

describe("moniepoint-business-overlap.xlsx", () => {
  it("reads its eight lines with the same template, balances per row", async () => {
    const file = await read(OVERLAP);
    const suggestion = suggestFormat(file.rows);
    expect(suggestion.templateId).toBe("moniepoint_business_v1");
    const s = parse(file.rows, file.numeric, suggestion.columnMap!);
    expect(s.lines).toHaveLength(expected.overlap.lines_read);
    expect(s.balanceCheck).toBe("ok");
    expect(s.openingBalanceKobo).toBe(BigInt(expected.overlap.opening_balance_kobo));
    expect(s.closingBalanceKobo).toBe(BigInt(expected.overlap.closing_balance_kobo));
    // Its first four lines are the sample's last four, byte for byte.
    const sampleFile = await read(SAMPLE);
    const sample = parse(sampleFile.rows, sampleFile.numeric, suggestion.columnMap!);
    const key = (l: (typeof s.lines)[number]) =>
      [l.valueDate, l.direction, l.amountKobo, l.balanceKobo, l.bankReference].join("|");
    expect(s.lines.slice(0, 4).map(key)).toEqual(sample.lines.slice(-4).map(key));
  });
});
