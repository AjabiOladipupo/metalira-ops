/**
 * Slice 6.4 (docs/PHASE_6.md decision 24): line_hash and occurrence. Two genuine equal same-day
 * credits both survive (occurrences 1 and 2); the same rows exported again hash the same; the
 * narration is not in the hash but is compared, normalised, for suspected duplicates.
 * The database twin (private.statement_lines_from_json) is checked against this in
 * tests/rls/bank-statements.test.ts.
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { hashStatementLines, lineHash, narrationKey } from "@/lib/billing/statement-dedupe";
import type { ParsedLine } from "@/lib/billing/statement-parse";

const ACCOUNT = "6F1C2D3E-0000-4000-8000-000000004410";

const line = (over: Partial<ParsedLine> = {}): ParsedLine => ({
  row: 2,
  valueDate: "2026-11-03",
  narration: "POS SETTLEMENT 0031",
  direction: "credit",
  amountKobo: 5_000_000n,
  balanceKobo: null,
  bankReference: null,
  ...over,
});

describe("hashStatementLines", () => {
  it("numbers two equal same-day credits 1 and 2, so both survive", () => {
    const hashed = hashStatementLines(ACCOUNT, [line({ row: 9 }), line({ row: 10 })]);
    expect(hashed.map((h) => h.occurrence)).toEqual([1, 2]);
    expect(hashed[0]!.lineHash).not.toBe(hashed[1]!.lineHash);
  });

  it("gives the same rows the same hashes when exported again, whatever their row numbers", () => {
    const first = hashStatementLines(ACCOUNT, [line({ row: 9 }), line({ row: 10 })]);
    const again = hashStatementLines(ACCOUNT, [
      line({ row: 3, narration: "POS SETTLEMENT" }),
      line({ row: 4 }),
    ]);
    expect(again.map((h) => h.lineHash)).toEqual(first.map((h) => h.lineHash));
  });

  it("keeps twins with different running balances as occurrence 1 each", () => {
    const hashed = hashStatementLines(ACCOUNT, [
      line({ row: 14, balanceKobo: 226_334_250n }),
      line({ row: 15, balanceKobo: 231_334_250n }),
    ]);
    expect(hashed.map((h) => h.occurrence)).toEqual([1, 1]);
    expect(hashed[0]!.lineHash).not.toBe(hashed[1]!.lineHash);
  });

  it("hashes the account, date, signed amount, balance, reference and occurrence", () => {
    const l = line({ direction: "debit", balanceKobo: -150n, bankReference: "FT1" });
    const expected = createHash("sha256")
      .update(`${ACCOUNT.toLowerCase()}|2026-11-03|-5000000|-150|FT1|1`)
      .digest("hex");
    expect(lineHash(ACCOUNT, l, 1)).toBe(expected);
    expect(lineHash(ACCOUNT.toLowerCase(), l, 1)).toBe(expected);
    // A credit and a debit of the same amount differ; so do accounts.
    expect(lineHash(ACCOUNT, { ...l, direction: "credit" }, 1)).not.toBe(expected);
    expect(lineHash("00000000-0000-4000-8000-000000000000", l, 1)).not.toBe(expected);
  });

  it("orders occurrences by row, whatever order the lines arrive in", () => {
    const hashed = hashStatementLines(ACCOUNT, [line({ row: 20 }), line({ row: 5 })]);
    expect(hashed.map((h) => [h.row, h.occurrence])).toEqual([
      [5, 1],
      [20, 2],
    ]);
  });
});

describe("narrationKey", () => {
  it("folds case, spaces, slashes and dashes", () => {
    expect(narrationKey(" trf/Coastline  Logistics - INV-0412 ")).toBe(
      "TRF COASTLINE LOGISTICS INV 0412",
    );
    expect(narrationKey("MARINA HOLDINGS PART PYMT INV0413")).toBe(
      narrationKey("marina  holdings part pymt inv0413"),
    );
  });
});
