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
 * - Slice 6.4c: a row with a charge is two lines, the transaction at its own amount and a bank
 *   charge; the balances run on inside the row; each part has its own stable hash. The ₦745,250
 *   salary debit with a ₦50 charge matches its ₦745,250 bank file exactly, and an invoice paid in
 *   full with a ₦50 charge matches on what the client sent.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { readSheet } from "read-excel-file/node";
import { describe, expect, it } from "vitest";

import { scoreCredit, type OpenInvoice } from "@/lib/billing/matching";
import { proposePayoutMatches, type PayoutCandidate } from "@/lib/billing/payout-matching";
import { hashStatementLines, lineHash, partHash } from "@/lib/billing/statement-dedupe";
import { statementColumnMapSchema, type StatementColumnMap } from "@/lib/billing/statement-format";
import {
  accountNumberEndings,
  parseStatementRows,
  statementLinesPayload,
} from "@/lib/billing/statement-parse";
import { formatNaira } from "@/lib/money";
import { suggestFormat, templateById } from "@/server/business/collections/statement-formats";
import { readXlsxRows } from "@/server/people/import/xlsx";

const path = (name: string) =>
  fileURLToPath(new URL(`../../../fixtures/statements/${name}`, import.meta.url));
const SAMPLE = readFileSync(path("moniepoint-business-sample.xlsx"));
const OVERLAP = readFileSync(path("moniepoint-business-overlap.xlsx"));

interface ExpectedLine {
  row: number;
  part: "whole" | "main" | "charge";
  kind: "transaction" | "bank_charge";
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
    rows: number;
    lines_read: number;
    credit_count: number;
    credit_total_kobo: string;
    debit_count: number;
    debit_total_kobo: string;
    charge_count: number;
    charge_total_kobo: string;
    settlement: { debit_total_kobo: string; credit_total_kobo: string };
    period_from: string;
    period_to: string;
    opening_balance_kobo: string;
    closing_balance_kobo: string;
    invoice_0412_credits: number;
  };
  lines: ExpectedLine[];
  overlap: {
    rows: number;
    lines_read: number;
    skipped: number;
    opening_balance_kobo: string;
    closing_balance_kobo: string;
  };
};

const ACCOUNT = "00000000-0000-4000-8000-000000004410";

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
      transactionAmountColumn: 11,
      chargeColumn: 17,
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
    const hashed = hashStatementLines(ACCOUNT, s.lines);
    expect(
      hashed.map((l) => ({
        row: l.row,
        part: l.part ?? "whole",
        kind: l.kind ?? "transaction",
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
    expect(s.charges).toEqual({
      count: expected.summary.charge_count,
      totalKobo: BigInt(expected.summary.charge_total_kobo),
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
    expect(s.lines).toHaveLength(expected.summary.lines_read); // a warning, never a refusal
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
        BigInt(expected.summary.settlement.debit_total_kobo),
      )}.`,
    ]);
    const missing = withCell(file.rows, 3, 23, "");
    expect(template.checkSummary!(missing, file.numeric, s)).toEqual([
      "The file's opening balance isn't shown or isn't a plain amount, so it isn't checked.",
    ]);
  });
});

describe("moniepoint-business-overlap.xlsx", () => {
  it("reads its eight rows with the same template, balances per row", async () => {
    const file = await read(OVERLAP);
    const suggestion = suggestFormat(file.rows);
    expect(suggestion.templateId).toBe("moniepoint_business_v1");
    const s = parse(file.rows, file.numeric, suggestion.columnMap!);
    expect(s.lines).toHaveLength(expected.overlap.lines_read);
    expect(s.balanceCheck).toBe("ok");
    expect(s.openingBalanceKobo).toBe(BigInt(expected.overlap.opening_balance_kobo));
    expect(s.closingBalanceKobo).toBe(BigInt(expected.overlap.closing_balance_kobo));
    // Its first four rows are the sample's last four, byte for byte, and hash the same, both
    // parts of a split row included: an overlapping file skips them.
    const sampleFile = await read(SAMPLE);
    const sample = parse(sampleFile.rows, sampleFile.numeric, suggestion.columnMap!);
    const key = (l: (typeof s.lines)[number]) =>
      [l.valueDate, l.direction, l.amountKobo, l.balanceKobo, l.bankReference, l.part].join("|");
    const repeats = expected.overlap.skipped;
    expect(s.lines.slice(0, repeats).map(key)).toEqual(sample.lines.slice(-repeats).map(key));
    const again = hashStatementLines(ACCOUNT, s.lines).map((l) => l.lineHash);
    const first = hashStatementLines(ACCOUNT, sample.lines).map((l) => l.lineHash);
    expect(again.slice(0, repeats)).toEqual(first.slice(-repeats));
    expect(again.slice(repeats).some((h) => first.includes(h))).toBe(false);
  });
});

describe("slice 6.4c: a charge is a line of its own", () => {
  async function sample() {
    const file = await read(SAMPLE);
    const map = suggestFormat(file.rows).columnMap!;
    return { file, map, s: parse(file.rows, file.numeric, map) };
  }
  const SALARY = "MPT2611270035";
  const INVOICE_CREDIT = "MPT2611100014";

  it("splits the ₦745,250 salary transfer from its ₦50 charge; together they are N", async () => {
    const { s } = await sample();
    const row = s.lines.filter((l) => l.bankReference === SALARY);
    expect(row.map((l) => [l.part, l.kind, l.direction, l.amountKobo])).toEqual([
      ["main", "transaction", "debit", 74_525_000n],
      ["charge", "bank_charge", "debit", 5_000n],
    ]);
    expect(row[0]!.row).toBe(row[1]!.row);
    expect(row[1]!.narration).toBe(`Bank charge ${SALARY}`);
    // Balances run on inside the row: before → before − L → after.
    expect(row[0]!.balanceKobo).toBe(row[0]!.balanceBeforeKobo! - 74_525_000n);
    expect(row[1]!.balanceBeforeKobo).toBe(row[0]!.balanceKobo);
    expect(row[1]!.balanceKobo).toBe(row[0]!.balanceBeforeKobo! - 74_530_000n);
  });

  it("splits a credit with a charge into the credit (L) and a charge debit, netting to O", async () => {
    const { s } = await sample();
    const row = s.lines.filter((l) => l.bankReference === INVOICE_CREDIT);
    expect(row.map((l) => [l.part, l.direction, l.amountKobo])).toEqual([
      ["main", "credit", 10_000_000n],
      ["charge", "debit", 5_000n],
    ]);
    expect(row[1]!.balanceKobo! - row[0]!.balanceBeforeKobo!).toBe(9_995_000n);
    // A credit with no charge stays one line.
    expect(s.lines.filter((l) => l.bankReference === "MPT2611030004").map((l) => l.part)).toEqual([
      undefined,
    ]);
  });

  it("keeps the file's totals: debits less credit-row charges are the settlement debits", async () => {
    const { s } = await sample();
    const creditCharges = s.lines
      .filter((l) => l.kind === "bank_charge" && l.bankReference === INVOICE_CREDIT)
      .reduce((n, l) => n + l.amountKobo, 0n);
    expect(s.debits.totalKobo - creditCharges).toBe(
      BigInt(expected.summary.settlement.debit_total_kobo),
    );
    expect(s.credits.totalKobo - creditCharges).toBe(
      BigInt(expected.summary.settlement.credit_total_kobo),
    );
    expect(s.openingBalanceKobo! + s.credits.totalKobo - s.debits.totalKobo).toBe(
      s.closingBalanceKobo,
    );
  });

  it("gives each part a stable hash from its row's, and a row with no charge its 6.4 hash", async () => {
    const { s } = await sample();
    const hashed = hashStatementLines(ACCOUNT, s.lines);
    const [main, charge] = hashed.filter((l) => l.bankReference === SALARY);
    const rowHash = lineHash(
      ACCOUNT,
      { ...main!, amountKobo: 74_530_000n, balanceKobo: charge!.balanceKobo },
      1,
    );
    expect(main!.lineHash).toBe(partHash(rowHash, "main"));
    expect(charge!.lineHash).toBe(partHash(rowHash, "charge"));
    const whole = hashed.find((l) => l.bankReference === "MPT2611030004")!;
    expect(whole.lineHash).toBe(lineHash(ACCOUNT, whole, 1));
    expect(new Set(hashed.map((l) => l.lineHash)).size).toBe(hashed.length);
  });

  it("gives both parts of a split row the hash a 6.4b import stored the whole row under", async () => {
    const { s, file, map } = await sample();
    const old = parse(file.rows, file.numeric, {
      ...map,
      transactionAmountColumn: null,
      chargeColumn: null,
    });
    const wholeHashes = new Map(
      hashStatementLines(ACCOUNT, old.lines).map((l) => [l.row, l.lineHash] as const),
    );
    for (const line of hashStatementLines(ACCOUNT, s.lines)) {
      expect(line.rowHash).toBe(wholeHashes.get(line.row));
    }
  });

  it("refuses a row with no charge whose amount isn't its settlement amount", async () => {
    const { file, map } = await sample();
    const row = expected.lines.find((l) => l.part === "whole" && l.direction === "debit")!.row;
    const rows = withCell(file.rows, row, 11, "1");
    const numeric = file.numeric.map((r, i) =>
      i === row - 1 ? r.map((c, j) => (j === 11 ? true : c)) : r,
    );
    const s = parse(rows, numeric, map);
    expect(s.refused.map((r) => [r.row, r.column])).toEqual([[row, "L"]]);
  });

  it("sends part and kind to the database for every line", async () => {
    const { s } = await sample();
    const payload = statementLinesPayload(s).filter((l) => l.bank_reference === SALARY);
    expect(payload).toEqual([
      expect.objectContaining({ part: "main", kind: "transaction", amount_kobo: "74525000" }),
      expect.objectContaining({ part: "charge", kind: "bank_charge", amount_kobo: "5000" }),
    ]);
  });

  it("matches the ₦745,250 salary debit to its ₦745,250 bank file exactly; the charge is never a candidate", async () => {
    const { s, file, map } = await sample();
    const bankFile: PayoutCandidate = {
      basis: "batch_total",
      targetId: "batch-1",
      fileId: "batch-1",
      runId: "run-1",
      amountKobo: 74_525_000n,
      madeOn: "2026-11-25",
      periodEnd: "2026-10-31",
      offCycle: false,
      staffId: null,
      workerName: null,
      itemCount: 7,
    };
    // As the server's step: debit transaction lines only.
    const debits = s.lines
      .map((l, i) => ({ ...l, id: `line-${i}` }))
      .filter((l) => l.direction === "debit" && (l.kind ?? "transaction") === "transaction");
    const proposals = proposePayoutMatches(debits, [bankFile]);
    const salary = debits.find((l) => l.bankReference === SALARY)!;
    expect(proposals.get(salary.id)).toMatchObject({ level: "exact", target: bankFile });
    expect([...proposals.values()].filter((p) => p.level === "exact")).toHaveLength(1);
    expect(debits.some((l) => l.narration === `Bank charge ${SALARY}`)).toBe(false);

    // Before 6.4c (no charge columns) the row read as ₦745,300 and matched nothing.
    const old = parse(file.rows, file.numeric, {
      ...map,
      transactionAmountColumn: null,
      chargeColumn: null,
    });
    const unsplit = old.lines.find((l) => l.bankReference === SALARY)!;
    expect(unsplit.amountKobo).toBe(74_530_000n);
    expect(old.lines).toHaveLength(expected.summary.rows);
    expect(proposePayoutMatches([{ ...unsplit, id: "old" }], [bankFile]).get("old")?.level).toBe(
      "none",
    );
  });

  it("matches an invoice paid in full with a ₦50 charge on what the client sent (L)", async () => {
    const { s } = await sample();
    const credit = s.lines.find(
      (l) => l.bankReference === INVOICE_CREDIT && l.direction === "credit",
    )!;
    const invoice: OpenInvoice = {
      id: "inv-420",
      numberValue: 420,
      clientId: "harbour",
      clientName: "Harbour Pilot Services",
      totalKobo: 10_000_000n,
      outstandingKobo: 10_000_000n,
      expectedWhtKobo: 0n,
      expectedVatWithheldKobo: 0n,
      whtRecordedKobo: 0n,
      vatWithheldKobo: 0n,
      clientDeductsWht: "not_deducted",
      clientWithholdsVat: false,
    };
    const clients = [{ id: "harbour", name: "Harbour Pilot Services", legalName: null }];
    const p = scoreCredit(
      { id: "c", amountKobo: credit.amountKobo, narration: credit.narration },
      [invoice],
      clients,
    );
    expect(p.level).toBe("exact");
    expect(p.allocations).toEqual([
      { invoiceId: "inv-420", amountKobo: 10_000_000n, whtKobo: 0n, vatWithheldKobo: 0n },
    ]);
    // The settlement credit (₦99,950) would only have been a part payment.
    const settled = scoreCredit(
      { id: "c", amountKobo: 9_995_000n, narration: credit.narration },
      [invoice],
      clients,
    );
    expect(settled.level).not.toBe("exact");
  });

  it("refuses a row whose amount and charge don't add up to its settlement amount", async () => {
    const { file, map } = await sample();
    const row = expected.lines.find((l) => l.bank_reference === SALARY)!.row;
    const rows = withCell(file.rows, row, 11, "745000"); // L off by ₦250
    const numeric = file.numeric.map((r, i) =>
      i === row - 1 ? r.map((c, j) => (j === 11 ? true : c)) : r,
    );
    const s = parse(rows, numeric, map);
    expect(s.refused).toEqual([
      {
        row,
        column: "L",
        message: `Row ${row}'s transaction amount and charge don't add up to its settlement debit.`,
      },
    ]);
    expect(s.lines.some((l) => l.bankReference === SALARY)).toBe(false);
    expect(s.balanceCheck).toBe("failed");
  });

  it("checks a split row as the row in the file, naming it once", async () => {
    const { file, map } = await sample();
    const row = expected.lines.find((l) => l.bank_reference === SALARY)!.row;
    const after = BigInt(
      expected.lines.find((l) => l.row === row && l.part === "charge")!.balance_kobo,
    );
    const rows = withCell(file.rows, row, 16, (Number(after + 1n) / 100).toString());
    const s = parse(rows, file.numeric, map);
    expect(s.balanceFailedRows).toEqual([row]);
    expect(s.balanceCheck).toBe("failed");
  });

  it("reads a debit that is all charge (no transaction amount) as one bank charge line", async () => {
    const { file, map } = await sample();
    // Row 9's transfer with its amount (L) set to 0 and its charge to the whole debit (N).
    const n = expected.lines
      .filter((l) => l.row === 9)
      .reduce((t, l) => t + BigInt(l.amount_kobo), 0n);
    let rows = withCell(file.rows, 9, 11, "0");
    rows = withCell(rows, 9, 17, (Number(n) / 100).toString());
    const s = parse(rows, file.numeric, map);
    const nine = s.lines.filter((l) => l.row === 9);
    expect(nine.map((l) => [l.part, l.kind, l.amountKobo])).toEqual([
      [undefined, "bank_charge", n],
    ]);
  });
});
