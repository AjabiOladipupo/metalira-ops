import "server-only";

import { readSheet } from "read-excel-file/node";

import { extractZipEntries, packStoredZip } from "./zip-guard";

/**
 * Reads the first sheet of an `.xlsx` file as rows of strings. Server only.
 *
 * - Values only: formulas are never evaluated. A formula cell gives the value the spreadsheet
 *   app saved with it, or blank when there is none.
 * - Numbers come back as the exact digits stored in the file (`parseNumber` returns the raw
 *   string), so naira amounts never pass through a float.
 * - Which cells were number cells is reported alongside, so the validator can tell when Excel
 *   dropped a leading zero from an account number or NIN typed into a number cell.
 * - Date cells become `YYYY-MM-DD` (the parser gives a UTC midnight `Date`).
 * - The archive is checked for zip bombs before parsing, then read through its central directory
 *   (slice 6.4b): bank exports written by streaming writers put each entry's sizes in a data
 *   descriptor after the data (flag bit 3), which the parser's own streaming unzipper refuses.
 *   Only the XML parts the guard inflated and checked are repacked, stored, for the parser.
 */

export const XLSX_LIMITS = {
  maxEntries: 200,
  /** Expanded XML inside the archive. A 5,000-row, 32-column sheet is well under 20 MB. */
  maxExpandedBytes: 50 * 1024 * 1024,
} as const;

export type XlsxReadResult =
  | {
      ok: true;
      rows: string[][];
      /** `numeric[r][c]` is true when that cell was a number cell. Same shape as `rows`. */
      numeric: boolean[][];
    }
  | { ok: false; reason: "unreadable" | "too_large" };

/** A number cell, kept as the exact digits stored in the file. */
class NumberCell {
  constructor(readonly digits: string) {}
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

export interface XlsxReadOptions {
  /**
   * Date cells with a time of day become `YYYY-MM-DD HH:MM:SS` instead of the date alone
   * (statements, slice 6.4b). The parser reads the stored wall-clock time as UTC, so this is the
   * time as written in the file.
   */
  keepTime?: boolean;
}

/** The parts the parser reads; images, printer settings and the rest are left behind. */
function isXmlPart(name: string): boolean {
  return name.endsWith(".xml") || name.endsWith(".xml.rels");
}

function cellToString(cell: unknown, keepTime = false): string {
  if (cell === null || cell === undefined) return "";
  if (typeof cell === "string") return cell;
  if (cell instanceof NumberCell) return cell.digits;
  if (typeof cell === "boolean") return cell ? "TRUE" : "FALSE";
  if (cell instanceof Date) {
    if (Number.isNaN(cell.getTime())) return "";
    const date = `${pad(cell.getUTCFullYear(), 4)}-${pad(cell.getUTCMonth() + 1, 2)}-${pad(cell.getUTCDate(), 2)}`;
    const h = cell.getUTCHours();
    const m = cell.getUTCMinutes();
    const sec = cell.getUTCSeconds();
    if (!keepTime || h + m + sec === 0) return date;
    return `${date} ${pad(h, 2)}:${pad(m, 2)}:${pad(sec, 2)}`;
  }
  return "";
}

export async function readXlsxRows(
  bytes: Uint8Array,
  options: XlsxReadOptions = {},
): Promise<XlsxReadResult> {
  const zip = extractZipEntries(bytes, XLSX_LIMITS, isXmlPart);
  if (!zip.ok)
    return { ok: false, reason: zip.reason === "too_large" ? "too_large" : "unreadable" };
  try {
    const packed = packStoredZip(zip.entries);
    zip.entries.clear();
    // A view of the packed bytes, not a copy.
    const input = Buffer.from(packed.buffer, packed.byteOffset, packed.byteLength);
    const data = await readSheet<NumberCell>(input, 1, {
      parseNumber: (raw: string) => new NumberCell(raw),
      trim: false,
    });
    return {
      ok: true,
      rows: data.map((row) => row.map((cell) => cellToString(cell, options.keepTime))),
      numeric: data.map((row) => row.map((cell) => cell instanceof NumberCell)),
    };
  } catch {
    return { ok: false, reason: "unreadable" };
  }
}
