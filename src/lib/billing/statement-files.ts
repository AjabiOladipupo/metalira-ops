/**
 * Statement files (slice 6.4): the private bucket, the size cap and the file checks the browser
 * and the server share. Isomorphic. The browser checks the name and size first to save a wasted
 * upload; the server checks the uploaded bytes again (magic bytes, size, an Excel archive's
 * expanded size) before anything is read.
 */

/** The private bucket (migration 20261127120000). No Storage policy: the server signs paths. */
export const STATEMENTS_BUCKET = "bank-statements";

export const MAX_STATEMENT_BYTES = 10 * 1024 * 1024;

export const STATEMENT_TYPES = {
  csv: { mime: "text/csv" },
  xlsx: { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
} as const;

export type StatementExt = keyof typeof STATEMENT_TYPES;

export const STATEMENT_ACCEPT = ".csv,.xlsx";
export const STATEMENT_TYPE_HINT = "A CSV or Excel (.xlsx) file of 10 MB or less.";

export function statementExtensionOf(fileName: string): StatementExt | null {
  const name = fileName.trim().toLowerCase();
  if (name.endsWith(".csv")) return "csv";
  if (name.endsWith(".xlsx")) return "xlsx";
  return null;
}

export type StatementFileCheck = { ok: true } | { ok: false; message: string };

/** The browser's check before uploading. */
export function checkChosenStatement(file: { name: string; size: number }): StatementFileCheck {
  if (statementExtensionOf(file.name) === null) {
    return {
      ok: false,
      message: "Upload a CSV or Excel (.xlsx) file. Save PDF or .xls statements as CSV first.",
    };
  }
  if (file.size <= 0) return { ok: false, message: "The file is empty. Choose another." };
  if (file.size > MAX_STATEMENT_BYTES) {
    return {
      ok: false,
      message: "The file is larger than 10 MB. Export a shorter period and import each part.",
    };
  }
  return { ok: true };
}

const ZIP = [0x50, 0x4b, 0x03, 0x04];
const OLE = [0xd0, 0xcf, 0x11, 0xe0];
const PDF = [0x25, 0x50, 0x44, 0x46];

function startsWith(bytes: Uint8Array, magic: readonly number[]): boolean {
  return magic.every((b, i) => bytes[i] === b);
}

/**
 * The server's check of the uploaded bytes: an .xlsx is a zip archive; a CSV is text (no zip,
 * old Excel or PDF signature and no NUL bytes).
 */
export function checkStatementBytes(bytes: Uint8Array, ext: StatementExt): StatementFileCheck {
  if (bytes.byteLength === 0) return { ok: false, message: "The file is empty. Choose another." };
  if (bytes.byteLength > MAX_STATEMENT_BYTES) {
    return {
      ok: false,
      message: "The file is larger than 10 MB. Export a shorter period and import each part.",
    };
  }
  if (ext === "xlsx") {
    return startsWith(bytes, ZIP)
      ? { ok: true }
      : { ok: false, message: "This isn't an Excel (.xlsx) file. Save it as .xlsx or CSV." };
  }
  if (startsWith(bytes, ZIP) || startsWith(bytes, OLE) || startsWith(bytes, PDF)) {
    return {
      ok: false,
      message: "This isn't a CSV file. Export the statement as CSV or Excel (.xlsx).",
    };
  }
  if (bytes.includes(0)) {
    return { ok: false, message: "This isn't a text CSV file. Export the statement as CSV again." };
  }
  return { ok: true };
}
