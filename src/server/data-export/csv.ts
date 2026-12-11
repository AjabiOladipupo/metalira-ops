import { csvCell } from "@/server/people/import/csv";

/**
 * CSV for the data exports (slice 9.2). Pure, so tests/unit/data-export checks it.
 *
 * - Every cell goes through the shared `csvCell` unless it is a plain number: a value starting
 *   with `=`, `+`, `-`, `@`, tab or carriage return (even after leading spaces) opens as text,
 *   never as a formula; quotes, commas and line breaks are quoted.
 * - Files start with a UTF-8 byte order mark and end lines with CRLF, as every other download.
 * - Values are written as the database holds them: dates and times in ISO form, money in kobo
 *   (whole numbers, as stored, with the row's currency), booleans as true or false, lists and
 *   JSON as JSON. Nothing is rounded or converted.
 */

export const CSV_BOM = "﻿";
export const CRLF = "\r\n";

/** A plain number ("12", "-1250", "3.5"): written as is, so a spreadsheet reads it as a number. */
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

/** One cell's text from any value the Data API returns. */
export function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  return JSON.stringify(value);
}

/** One cell, escaped: plain numbers as they are, anything else through `csvCell`. */
export function exportCell(value: unknown): string {
  const text = cellText(value);
  return PLAIN_NUMBER.test(text) ? text : csvCell(text);
}

/** One line with its CRLF. */
export function csvLine(values: readonly unknown[]): string {
  return `${values.map(exportCell).join(",")}${CRLF}`;
}

/**
 * A whole CSV as pieces: the byte order mark and header, then one piece per batch of rows, so a
 * file of any length is written without being held whole. `rows` yields arrays of row objects
 * (a page from the database at a time).
 */
export async function* csvPieces(
  columns: readonly string[],
  pages: AsyncIterable<readonly Record<string, unknown>[]>,
  options: {
    /** The header line's names, one per column (the column names when left out). */
    labels?: readonly string[];
    cell?: (row: Record<string, unknown>, column: string) => unknown;
  } = {},
): AsyncGenerator<string> {
  const cell = options.cell ?? ((row, column) => row[column]);
  yield `${CSV_BOM}${csvLine(options.labels ?? columns)}`;
  for await (const page of pages) {
    if (page.length === 0) continue;
    let text = "";
    for (const row of page) text += csvLine(columns.map((column) => cell(row, column)));
    yield text;
  }
}
