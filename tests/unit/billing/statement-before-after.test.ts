/**
 * Slice 6.4b: Excel number cells printed with more digits than the float needs, serial dates with
 * a time of day, and the per-row balance check (balance before and after on every row).
 */
import { describe, expect, it } from "vitest";

import { parseXlsxNumberAmount } from "@/lib/billing/statement-amount";
import { statementColumnMapSchema } from "@/lib/billing/statement-format";
import { parseStatementDateTime, parseStatementRows } from "@/lib/billing/statement-parse";

describe("parseXlsxNumberAmount through the float's shortest decimal", () => {
  it.each([
    ["1234.5599999999999", 123_456n],
    ["0.10000000000000001", 10n],
    ["642312.50000000000", 64_231_250n],
    ["5000.0000000000000", 500_000n],
    ["-1500.0999999999999", -150_010n],
    ["999999999999.99", 99_999_999_999_999n],
    ["1E3", 100_000n],
  ])("takes %j as %s kobo", (stored, kobo) => {
    expect(parseXlsxNumberAmount(stored)).toEqual({ ok: true, kobo });
  });

  it.each([
    ["1234.5650000000001"],
    ["-1500.1000000000001"], // a float of its own, not -1500.10 // shortest is 1234.565: three decimals
    ["417779.99999999994"],
    ["0.30000000000000004"],
    ["1.5E-2"],
    ["1e-7"],
    ["12345678901234.567"], // more than 15 significant digits
    ["NaN"],
    ["Infinity"],
  ])("refuses %j as inexact", (stored) => {
    expect(parseXlsxNumberAmount(stored)).toEqual({ ok: false, problem: "inexact" });
  });
});

describe("parseStatementDateTime", () => {
  it.each([
    ["46328.604166666664", true, { date: "2026-11-02", time: "14:30:00" }],
    ["46328", true, { date: "2026-11-02", time: null }],
    // A hair before midnight stays on its day.
    ["46328.99999999", true, { date: "2026-11-02", time: "23:59:59" }],
    ["46328.0000115740741", true, { date: "2026-11-02", time: "00:00:01" }],
    ["2026-11-02 08:15:42", false, { date: "2026-11-02", time: "08:15:42" }],
    ["02/11/2026 2:05 PM", false, { date: "2026-11-02", time: "14:05:00" }],
    ["02/11/2026", false, { date: "2026-11-02", time: null }],
  ] as const)("reads %j", (text, numberCell, expected) => {
    expect(parseStatementDateTime(text, "dmy", numberCell)).toEqual(expected);
  });

  it("refuses serials outside 2000 to 2099", () => {
    expect(parseStatementDateTime("36525.5", "dmy", true)).toBeNull();
    expect(parseStatementDateTime("4.6E4", "dmy", true)).toBeNull();
  });
});

const HEADER = ["Date", "Narration", "Debit", "Credit", "Before", "After"];
const map = statementColumnMapSchema.parse({
  version: 1,
  headerRow: 1,
  dateColumn: 0,
  dateOrder: "dmy",
  narrationColumn: 1,
  amount: { mode: "split", creditColumn: 3, debitColumn: 2 },
  balanceColumn: 5,
  balanceBeforeColumn: 4,
  referenceColumn: null,
  headers: HEADER,
});

function parsed(rows: string[][]) {
  const out = parseStatementRows([HEADER, ...rows], map);
  if (!out.ok) throw new Error(out.message);
  return out.statement;
}

describe("the per-row balance check", () => {
  it("passes when every row's before − debit + credit is its after, in any order", () => {
    const s = parsed([
      ["01/11/2026 09:00", "B", "", "50.00", "900.00", "950.00"],
      ["01/11/2026 09:00", "A", "100.00", "", "1,000.00", "900.00"],
      ["02/11/2026 10:00", "C", "0.01", "", "950.00", "949.99"],
    ]);
    expect(s).toMatchObject({
      balanceMode: "before_after",
      balanceFailedRows: [],
      balanceCheck: "ok",
      openingBalanceKobo: 100_000n,
      closingBalanceKobo: 94_999n,
    });
  });

  it("fails, naming each row, when a row is off by one kobo", () => {
    const s = parsed([
      ["01/11/2026", "A", "100.00", "", "1,000.00", "900.00"],
      ["02/11/2026", "B", "", "50.00", "900.00", "950.01"],
    ]);
    expect(s.balanceFailedRows).toEqual([3]);
    expect(s.balanceCheck).toBe("failed");
    expect(s.lines).toHaveLength(2);
  });

  it("fails when the rows don't form one run, and opens with the oldest row", () => {
    const s = parsed([
      ["01/11/2026", "A", "100.00", "", "1,000.00", "900.00"],
      ["03/11/2026", "C", "10.00", "", "800.00", "790.00"],
    ]);
    expect(s.balanceFailedRows).toEqual([]);
    expect(s.balanceCheck).toBe("failed");
    expect(s.openingBalanceKobo).toBe(100_000n);
    expect(s.closingBalanceKobo).toBe(79_000n);
  });

  it("passes a run that ends at the balance it began with", () => {
    const s = parsed([
      ["01/11/2026", "A", "100.00", "", "1,000.00", "900.00"],
      ["02/11/2026", "B", "", "100.00", "900.00", "1,000.00"],
    ]);
    expect(s.balanceCheck).toBe("ok");
    expect(s.openingBalanceKobo).toBe(100_000n);
    expect(s.closingBalanceKobo).toBe(100_000n);
  });

  it("refuses a row whose balance didn't move: it didn't go through", () => {
    const s = parsed([
      ["01/11/2026", "A", "100.00", "", "1,000.00", "900.00"],
      ["02/11/2026", "FAILED CREDIT", "", "500.00", "900.00", "900.00"],
    ]);
    expect(s.lines.map((l) => l.narration)).toEqual(["A"]);
    expect(s.refused).toEqual([
      {
        row: 3,
        column: null,
        message:
          "Row 3 has an amount but the same balance before and after, so it didn't go through.",
      },
    ]);
    expect(s.balanceCheck).toBe("failed");
  });

  it("fails, naming them, when some rows lack a balance", () => {
    const s = parsed([
      ["01/11/2026", "A", "100.00", "", "1,000.00", "900.00"],
      ["02/11/2026", "B", "", "50.00", "", "950.00"],
    ]);
    expect(s.balanceCheck).toBe("failed");
    expect(s.balanceFailedRows).toEqual([3]);
  });

  it("refuses an unreadable balance before, and checks nothing when one is blank", () => {
    const refused = parsed([["01/11/2026", "A", "100.00", "", "1.234", "900.00"]]);
    expect(refused.refused[0]).toMatchObject({ row: 2, column: "E" });
    const blank = parsed([["01/11/2026", "A", "100.00", "", "", "900.00"]]);
    expect(blank.balanceCheck).toBe("none");
    expect(blank.openingBalanceKobo).toBeNull();
  });

  it("needs a balance after when a balance before is mapped", () => {
    const result = statementColumnMapSchema.safeParse({
      ...map,
      balanceColumn: null,
      balanceBeforeColumn: 4,
    });
    expect(result.success).toBe(false);
  });
});
