/**
 * Slice 6.4 (docs/PHASE_6.md decisions 22 to 24): rows to statement lines with a column map.
 * Dates, DR/CR and signed amounts, refused rows named by row and column (never by the cell's
 * text), rows that hold no transaction, narrations kept as text (formula characters included),
 * the balance check, the account number's last four digits, and the mapping guess.
 */
import { describe, expect, it } from "vitest";

import {
  columnLetter,
  formatFits,
  statementColumnMapSchema,
  suggestColumnMap,
  type StatementColumnMap,
} from "@/lib/billing/statement-format";
import {
  MAX_STATEMENT_LINES,
  accountNumberEndings,
  parseStatementDate,
  parseStatementRows,
  type ParsedStatement,
} from "@/lib/billing/statement-parse";

const split: StatementColumnMap = {
  version: 1,
  headerRow: 1,
  dateColumn: 0,
  dateOrder: "dmy",
  narrationColumn: 1,
  amount: { mode: "split", creditColumn: 3, debitColumn: 2 },
  balanceColumn: 4,
  referenceColumn: null,
  headers: ["Date", "Narration", "Debit", "Credit", "Balance"],
};

function parsed(rows: string[][], map = split, numeric?: boolean[][]): ParsedStatement {
  const out = parseStatementRows(rows, map, numeric);
  if (!out.ok) throw new Error(out.message);
  return out.statement;
}

const HEADER = ["Date", "Narration", "Debit", "Credit", "Balance"];

describe("parseStatementDate", () => {
  it.each([
    ["2026-10-30", "dmy", "2026-10-30"],
    ["30/10/2026", "dmy", "2026-10-30"],
    ["30-10-2026", "dmy", "2026-10-30"],
    ["30.10.2026", "dmy", "2026-10-30"],
    ["3/1/2026", "dmy", "2026-01-03"],
    ["3/1/2026", "mdy", "2026-03-01"],
    ["10/30/2026", "mdy", "2026-10-30"],
    ["30-Oct-2026", "dmy", "2026-10-30"],
    ["30 Oct 2026", "dmy", "2026-10-30"],
    ["30 October 2026", "dmy", "2026-10-30"],
    ["30-OCT-2026", "dmy", "2026-10-30"],
    ["30Oct2026", "dmy", "2026-10-30"],
    ["03 Sept 2026", "dmy", "2026-09-03"],
    ["30/10/2026 14:22", "dmy", "2026-10-30"],
    ["30/10/2026 2:22 PM", "dmy", "2026-10-30"],
    ["2026-10-30T09:15:00", "dmy", "2026-10-30"],
  ] as const)("reads %j (%s) as %s", (text, order, iso) => {
    expect(parseStatementDate(text, order)).toBe(iso);
  });

  it.each([
    ["30/10/26"],
    ["31/11/2026"],
    ["29/02/2026"],
    ["13/13/2026"],
    ["2026/10/30"],
    ["30 Octo 2026"],
    ["30 Foo 2026"],
    ["1999-12-31"],
    ["yesterday"],
    [""],
  ])("refuses %j", (text) => {
    expect(parseStatementDate(text, "dmy")).toBeNull();
  });

  it("reads Excel serial dates only from number cells", () => {
    expect(parseStatementDate("46325", "dmy", true)).toBe("2026-10-30");
    expect(parseStatementDate("46325.5", "dmy", true)).toBe("2026-10-30");
    expect(parseStatementDate("46325", "dmy", false)).toBeNull();
    expect(parseStatementDate("30/10/2026", "dmy", true)).toBeNull();
    expect(parseStatementDate("1200", "dmy", true)).toBeNull();
  });
});

describe("parseStatementRows", () => {
  it("reads credits and debits exactly, with totals, period and the balance check", () => {
    const s = parsed([
      HEADER,
      ["", "Opening balance", "", "", "1,000.00"],
      ["01/10/2026", "TRF IN", "", "642,312.50", "643,312.50"],
      ["02/10/2026", "CHARGES", "52.50", "", "643,260.00"],
      ["", "", "", "", ""],
      ["", "Closing balance", "", "", "643,260.00"],
    ]);
    expect(s.lines).toEqual([
      {
        row: 3,
        valueDate: "2026-10-01",
        narration: "TRF IN",
        direction: "credit",
        amountKobo: 64_231_250n,
        balanceKobo: 64_331_250n,
        bankReference: null,
      },
      {
        row: 4,
        valueDate: "2026-10-02",
        narration: "CHARGES",
        direction: "debit",
        amountKobo: 5_250n,
        balanceKobo: 64_326_000n,
        bankReference: null,
      },
    ]);
    expect(s.credits).toEqual({ count: 1, totalKobo: 64_231_250n });
    expect(s.debits).toEqual({ count: 1, totalKobo: 5_250n });
    expect(s.periodFrom).toBe("2026-10-01");
    expect(s.periodTo).toBe("2026-10-02");
    expect(s.openingBalanceKobo).toBe(100_000n);
    expect(s.closingBalanceKobo).toBe(64_326_000n);
    expect(s.balanceCheck).toBe("ok");
    expect(s.nonTransactionRows).toEqual([2, 6]);
    expect(s.refusedCount).toBe(0);
  });

  it("works out the balances of a newest-first statement and flags one that doesn't add up", () => {
    const newestFirst = parsed([
      HEADER,
      ["02/10/2026", "CHARGES", "52.50", "", "643,260.00"],
      ["01/10/2026", "TRF IN", "", "642,312.50", "643,312.50"],
    ]);
    expect(newestFirst.openingBalanceKobo).toBe(100_000n);
    expect(newestFirst.closingBalanceKobo).toBe(64_326_000n);
    expect(newestFirst.balanceCheck).toBe("ok");

    const gap = parsed([
      HEADER,
      ["01/10/2026", "TRF IN", "", "100.00", "1,100.00"],
      ["03/10/2026", "TRF IN", "", "100.00", "1,300.00"],
    ]);
    expect(gap.balanceCheck).toBe("failed");

    const noBalance = parsed([HEADER, ["01/10/2026", "TRF IN", "", "100.00", ""]]);
    expect(noBalance.balanceCheck).toBe("none");
    expect(noBalance.openingBalanceKobo).toBeNull();
  });

  it("treats 0.00 and - as an empty credit or debit column", () => {
    const s = parsed([
      HEADER,
      ["01/10/2026", "A", "0.00", "100.00", ""],
      ["01/10/2026", "B", "50.00", "-", ""],
    ]);
    expect(s.lines.map((l) => [l.direction, l.amountKobo])).toEqual([
      ["credit", 10_000n],
      ["debit", 5_000n],
    ]);
  });

  it("refuses rows by row and column, never quoting the cell", () => {
    const secret = "ACCT 0123456789 OKAFOR";
    const s = parsed([
      HEADER,
      ["01/10/2026", secret, "", "₦100.00", ""],
      ["01/10/2026", secret, "10.00", "20.00", ""],
      ["01/10/2026", secret, "", "", ""],
      ["31/09/2026", secret, "", "1.00", ""],
      ["", secret, "", "5.00", ""],
      ["01/10/2026", secret, "", "(5.00)", ""],
      ["01/10/2026", secret, "", "5.00", "1,2,3"],
      ["01/10/2026", "fine", "", "5.00", ""],
    ]);
    expect(s.lines).toHaveLength(1);
    expect(s.refusedCount).toBe(7);
    expect(s.refused.map((r) => r.message)).toEqual([
      "Amount in row 2, column D isn't a plain amount like 1,234.56.",
      "Row 3 has both a credit and a debit.",
      "Row 4 has a date but no credit or debit.",
      "Date in row 5 isn't a date we read, like 30/10/2026 or 30-Oct-2026.",
      "Row 6 has an amount but no date.",
      "Row 7 has a negative amount in D. Map the money as one signed amount instead.",
      "Amount in row 8, column E isn't a plain amount like 1,234.56.",
    ]);
    expect(JSON.stringify(s.refused)).not.toContain("OKAFOR");
    expect(JSON.stringify(s.refused)).not.toContain("0123456789");
  });

  it("reads one signed amount: positive credit, negative debit, zero refused", () => {
    const map: StatementColumnMap = {
      ...split,
      amount: { mode: "signed", amountColumn: 2 },
      balanceColumn: null,
      headers: ["Date", "Details", "Amount"],
    };
    const s = parsed(
      [
        ["Date", "Details", "Amount"],
        ["01/10/2026", "IN", "1,000.00"],
        ["01/10/2026", "OUT", "-250.00"],
        ["01/10/2026", "OUT BRACKETS", "(250.00)"],
        ["01/10/2026", "ZERO", "0.00"],
      ],
      map,
    );
    expect(s.lines.map((l) => [l.direction, l.amountKobo])).toEqual([
      ["credit", 100_000n],
      ["debit", 25_000n],
      ["debit", 25_000n],
    ]);
    // A dated row with a zero amount is refused, never passed over as "not a transaction".
    expect(s.nonTransactionRows).toEqual([]);
    expect(s.refused.map((r) => r.message)).toEqual(["Row 5 has an amount of zero."]);
  });

  it("reads an amount with a DR/CR column", () => {
    const map: StatementColumnMap = {
      ...split,
      amount: { mode: "drcr", amountColumn: 2, drcrColumn: 3 },
      balanceColumn: null,
      headers: ["Date", "Details", "Amount", "DR/CR"],
    };
    const s = parsed(
      [
        ["Date", "Details", "Amount", "DR/CR"],
        ["01/10/2026", "IN", "1,000.00", "CR"],
        ["01/10/2026", "OUT", "250.00", " dr "],
        ["01/10/2026", "OUT", "250.00", "D"],
        ["01/10/2026", "IN", "5.00", "Credit"],
        ["01/10/2026", "??", "5.00", "X"],
        ["01/10/2026", "NEG", "-5.00", "DR"],
      ],
      map,
    );
    expect(s.lines.map((l) => [l.direction, l.amountKobo])).toEqual([
      ["credit", 100_000n],
      ["debit", 25_000n],
      ["debit", 25_000n],
      ["credit", 500n],
    ]);
    expect(s.refused.map((r) => r.message)).toEqual([
      "Row 6 isn't marked DR or CR.",
      "Row 7 has a negative amount and a DR/CR column. Use one or the other.",
    ]);
  });

  it("keeps formula characters in narrations as plain text and cleans control characters", () => {
    const s = parsed([
      HEADER,
      ["01/10/2026", '=HYPERLINK("http://evil.example","x")', "", "1.00", ""],
      ["01/10/2026", "+234 TRF", "", "1.00", ""],
      ["01/10/2026", "@SUM(A1)", "", "1.00", ""],
      ["01/10/2026", "-CHARGES", "", "1.00", ""],
      ["01/10/2026", "LINE\u0000ONE\tTWO\nTHREE", "", "1.00", ""],
      ["01/10/2026", "x".repeat(600), "", "1.00", ""],
    ]);
    expect(s.lines.map((l) => l.narration)).toEqual([
      '=HYPERLINK("http://evil.example","x")',
      "+234 TRF",
      "@SUM(A1)",
      "-CHARGES",
      "LINE ONE TWO THREE",
      "x".repeat(500),
    ]);
  });

  it("takes Excel number cells only when exact, and serial dates from number cells", () => {
    const rows = [
      HEADER,
      ["46325", "EXACT", "", "642312.5", "642312.5"],
      ["46325", "FLOAT", "", "417779.99999999994", ""],
    ];
    const numeric = [
      [false, false, false, false, false],
      [true, false, false, true, true],
      [true, false, false, true, false],
    ];
    const s = parsed(rows, split, numeric);
    expect(s.lines).toHaveLength(1);
    expect(s.lines[0]).toMatchObject({ valueDate: "2026-10-30", amountKobo: 64_231_250n });
    expect(s.refused[0]?.message).toBe(
      "Amount in row 3, column D isn't exact: export as text or CSV.",
    );
  });

  it("refuses references over 100 characters and keeps shorter ones", () => {
    const map = { ...split, referenceColumn: 5, headers: [...HEADER, "Ref"] };
    const s = parsed(
      [
        [...HEADER, "Ref"],
        ["01/10/2026", "A", "", "1.00", "", " FT123 "],
        ["01/10/2026", "B", "", "1.00", "", "R".repeat(101)],
      ],
      map,
    );
    expect(s.lines[0]?.bankReference).toBe("FT123");
    expect(s.refused[0]?.message).toBe("Reference in row 3 is longer than 100 characters.");
  });

  it("refuses a file with more than 20,000 lines", () => {
    const rows = [HEADER];
    for (let i = 0; i <= MAX_STATEMENT_LINES; i += 1)
      rows.push(["01/10/2026", "X", "", "1.00", ""]);
    const out = parseStatementRows(rows, split);
    expect(out.ok).toBe(false);
  });

  it("says when the header row is past the end of the file", () => {
    const out = parseStatementRows([HEADER], { ...split, headerRow: 4 });
    expect(out).toEqual({ ok: false, message: "The file has no row 4 for the column titles." });
  });
});

describe("accountNumberEndings", () => {
  it("gives only the last four digits of 10-digit numbers above the header", () => {
    const rows = [
      ["Account Number", "0123454410"],
      ["Phone", "08031234567"],
      ["Note", "acct 9988776655 and 12345"],
      HEADER,
      ["01/10/2026", "TRF FROM 1111111111", "", "1.00", ""],
    ];
    expect(accountNumberEndings(rows, 4)).toEqual(["4410", "6655"]);
    expect(accountNumberEndings(rows, 1)).toEqual([]);
  });
});

describe("column maps", () => {
  it("guesses the mapping from the titles, preferring the value date", () => {
    const rows = [
      ["Account Number", "0123454410"],
      [],
      ["Trans Date", "Value Date", "Reference", "Narration", "Debit", "Credit", "Balance"],
      ["30/10/2026", "30/10/2026", "FT1", "X", "", "1.00", "1.00"],
    ];
    expect(suggestColumnMap(rows)).toEqual({
      version: 1,
      headerRow: 3,
      dateColumn: 1,
      dateOrder: "dmy",
      narrationColumn: 3,
      amount: { mode: "split", creditColumn: 5, debitColumn: 4 },
      balanceColumn: 6,
      referenceColumn: 2,
      headers: ["Trans Date", "Value Date", "Reference", "Narration", "Debit", "Credit", "Balance"],
    });
  });

  it("guesses a signed amount, a DR/CR column and month-first dates", () => {
    expect(
      suggestColumnMap([
        ["Posting Date", "Transaction Details", "Amount", "Dr/Cr"],
        ["10/30/2026", "X", "1.00", "CR"],
      ]),
    ).toMatchObject({
      dateOrder: "mdy",
      amount: { mode: "drcr", amountColumn: 2, drcrColumn: 3 },
      balanceColumn: null,
      referenceColumn: null,
    });
    expect(
      suggestColumnMap([
        ["Date", "Description", "Amount"],
        ["30/10/2026", "X", "-1.00"],
      ]),
    ).toMatchObject({ amount: { mode: "signed", amountColumn: 2 } });
    expect(suggestColumnMap([["Name", "Phone"]])).toBeNull();
  });

  it("refuses a map that uses one column twice", () => {
    const bad = { ...split, narrationColumn: 0 };
    expect(statementColumnMapSchema.safeParse(bad).success).toBe(false);
    expect(statementColumnMapSchema.safeParse(split).success).toBe(true);
  });

  it("offers a saved format only when the file's titles sit in the same columns", () => {
    expect(formatFits(split, [HEADER])).toBe(true);
    expect(formatFits(split, [["date", "NARRATION", "debit", "credit", "balance"]])).toBe(true);
    expect(formatFits(split, [["Date", "Narration", "Credit", "Debit", "Balance"]])).toBe(false);
    expect(formatFits(split, [])).toBe(false);
  });

  it("names columns as a spreadsheet does", () => {
    expect([0, 1, 25, 26, 27, 49].map(columnLetter)).toEqual(["A", "B", "Z", "AA", "AB", "AX"]);
  });
});

describe("money and security review fixes", () => {
  it("treats -0.00, (0.00) and +0 in a credit or debit column as empty, never a zero line", () => {
    const s = parsed([
      HEADER,
      ["01/10/2026", "A", "-0.00", "100.00", ""],
      ["01/10/2026", "B", "50.00", "(0.00)", ""],
      ["01/10/2026", "C", "+0", "0,000.00", ""],
    ]);
    expect(s.lines.map((l) => [l.direction, l.amountKobo])).toEqual([
      ["credit", 10_000n],
      ["debit", 5_000n],
    ]);
    expect(s.lines.every((l) => l.amountKobo > 0n)).toBe(true);
    // "0,000.00" isn't a plain amount (a zero-led group), so row 4 is refused, not passed over.
    expect(s.refused.map((r) => r.row)).toEqual([4]);
  });

  it("fails the balance check when a row at either end is refused", () => {
    const s = parsed([
      HEADER,
      ["01/10/2026", "IN", "", "100.00", "1,100.00"],
      ["02/10/2026", "IN", "", "100.00", "1,200.00"],
      ["03/10/2026", "LOST CREDIT", "", "₦50.00", "1,250.00"],
    ]);
    expect(s.lines).toHaveLength(2);
    expect(s.balanceCheck).toBe("failed");
  });

  it("fails the balance check when a line doesn't follow from the one before", () => {
    const s = parsed([
      HEADER,
      ["01/10/2026", "IN", "", "100.00", "1,100.00"],
      ["02/10/2026", "OUT", "100.00", "", "1,100.00"],
      ["03/10/2026", "IN", "", "100.00", "1,100.00"],
    ]);
    // Opening 1,000 + 200 − 100 = 1,100 adds up overall, but line 2 doesn't follow line 1.
    expect(s.balanceCheck).toBe("failed");
  });

  it("finds the order of a single-day newest-first statement from its balances", () => {
    const s = parsed([
      HEADER,
      ["01/10/2026", "SECOND", "40.00", "", "1,060.00"],
      ["01/10/2026", "FIRST", "", "100.00", "1,100.00"],
    ]);
    expect(s.balanceCheck).toBe("ok");
    expect(s.openingBalanceKobo).toBe(100_000n);
    expect(s.closingBalanceKobo).toBe(106_000n);
  });

  it("reads a signed amount with credits negative when the map says so", () => {
    const map: StatementColumnMap = {
      ...split,
      amount: { mode: "signed", amountColumn: 2, creditSign: "negative" },
      balanceColumn: null,
      headers: ["Date", "Details", "Amount"],
    };
    const s = parsed(
      [
        ["Date", "Details", "Amount"],
        ["01/10/2026", "IN", "-1,000.00"],
        ["01/10/2026", "OUT", "250.00"],
      ],
      map,
    );
    expect(s.lines.map((l) => [l.direction, l.amountKobo])).toEqual([
      ["credit", 100_000n],
      ["debit", 25_000n],
    ]);
  });

  it("names columns by letter only, so a transaction row taken as the header leaks nothing", () => {
    const rows = [
      ["01/10/2026", "TRF FRM JOHN ADEYEMI 0123456789", "", "100.00", ""],
      ["02/10/2026", "OKAFOR", "", "₦5.00", ""],
      ["03/10/2026", "OKAFOR", "", "5.00", "1,2"],
    ];
    const s = parsed(rows);
    const text = JSON.stringify(s.refused);
    expect(s.refused.map((r) => r.column)).toEqual(["D", "E"]);
    expect(text).not.toContain("ADEYEMI");
    expect(text).not.toMatch(/[0-9]{10}/);
  });

  it("finds the account number above the first transaction whatever the header row", () => {
    const rows = [
      ["Account Number", "0123454410"],
      ["Date", "Narration", "Debit", "Credit", "Balance"],
      ["01/10/2026", "TRF 9988776655", "", "1.00", ""],
    ];
    expect(accountNumberEndings(rows, 3)).toEqual(["4410"]);
  });
});
