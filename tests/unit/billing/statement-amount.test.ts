/**
 * Slice 6.4 (docs/PHASE_6.md decision 23): statement amounts become kobo straight from their
 * text, never through a float or parseNairaToKobo. Every accepted form, every refused one, and
 * Excel number cells taken only when the stored digits are already exact.
 */
import { describe, expect, it } from "vitest";

import {
  MAX_STATEMENT_AMOUNT_KOBO,
  parseStatementAmount,
  parseXlsxNumberAmount,
} from "@/lib/billing/statement-amount";

const kobo = (text: string) => {
  const r = parseStatementAmount(text);
  if (!r.ok) throw new Error(`refused ${text}: ${r.problem}`);
  return r.kobo;
};
const problem = (text: string) => {
  const r = parseStatementAmount(text);
  return r.ok ? `accepted ${r.kobo}` : r.problem;
};

describe("parseStatementAmount", () => {
  it.each([
    ["1,234,567.89", 123_456_789n],
    ["1234567.8", 123_456_780n],
    ["1234567", 123_456_700n],
    ["642,312.50", 64_231_250n],
    ["0.01", 1n],
    ["0.5", 50n],
    ["999", 99_900n],
    ["1,000", 100_000n],
    ["  417,780.00  ", 41_778_000n],
    ["(1,234.00)", -123_400n],
    ["( 1,234.00 )", -123_400n],
    ["-1234", -123_400n],
    ["+1,234.56", 123_456n],
    ["-0.00", 0n],
    ["0", 0n],
    [" 1,500.00 ", 150_000n],
  ])("reads %j as %s kobo", (text, expected) => {
    expect(kobo(text)).toBe(expected);
  });

  it.each([
    ["", "empty"],
    ["   ", "empty"],
    ["₦1,234.00", "format"],
    ["NGN 1234", "format"],
    ["1 234.00", "format"],
    ["1,23,456.00", "format"],
    ["0,123", "format"],
    ["00,123.00", "format"],
    ["12,34", "format"],
    ["1234,567", "format"],
    [",123", "format"],
    ["1,234.", "format"],
    [".50", "format"],
    ["1.234", "format"],
    ["1.2.3", "format"],
    ["1e5", "format"],
    ["1.5E-2", "format"],
    ["1,234.00 CR", "format"],
    ["1,234.00DR", "format"],
    ["1234-", "format"],
    ["--1234", "format"],
    ["-(1234)", "format"],
    ["(-1234)", "format"],
    ["(1234", "format"],
    ["1234)", "format"],
    ["()", "format"],
    ["-", "format"],
    ["abc", "format"],
    ["0x10", "format"],
    ["١٢٣", "format"],
    ["12345678901234567", "range"],
    ["1,000,000,000,000.01", "range"],
  ])("refuses %j (%s)", (text, expected) => {
    expect(problem(text)).toBe(expected);
  });

  it("accepts the cap and refuses one kobo above it", () => {
    expect(kobo("1,000,000,000,000.00")).toBe(MAX_STATEMENT_AMOUNT_KOBO);
    expect(kobo("-1,000,000,000,000.00")).toBe(-MAX_STATEMENT_AMOUNT_KOBO);
    expect(problem("1000000000000.01")).toBe("range");
  });

  it("never loses a kobo where a float would", () => {
    // 0.1 + 0.2 and 1.005 are the classic float traps.
    expect(kobo("0.10") + kobo("0.20")).toBe(30n);
    expect(kobo("1.05")).toBe(105n);
    expect(kobo("123,456,789.07")).toBe(12_345_678_907n);
    expect(kobo("999,999,999,999.99")).toBe(99_999_999_999_999n);
  });
});

describe("parseXlsxNumberAmount (digits stored in an Excel number cell)", () => {
  it.each([
    ["642312.5", 64_231_250n],
    ["417780", 41_778_000n],
    ["-1500", -150_000n],
    ["0.01", 1n],
    ["1250000.00", 125_000_000n],
  ])("takes exact %j as %s kobo", (stored, expected) => {
    const r = parseXlsxNumberAmount(stored);
    expect(r).toEqual({ ok: true, kobo: expected });
  });

  it.each([
    ["417779.99999999994"],
    ["0.30000000000000004"],
    ["1.005"],
    ["1.5E-2"],
    ["1E+21"],
    ["1,234.00"],
    ["(12)"],
  ])("refuses %j as inexact", (stored) => {
    expect(parseXlsxNumberAmount(stored)).toEqual({ ok: false, problem: "inexact" });
  });

  it("refuses an empty cell and an amount past the cap", () => {
    expect(parseXlsxNumberAmount("")).toEqual({ ok: false, problem: "empty" });
    expect(parseXlsxNumberAmount("1000000000000.01")).toEqual({ ok: false, problem: "range" });
  });
});
