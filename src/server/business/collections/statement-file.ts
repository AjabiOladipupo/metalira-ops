import "server-only";

import { createHash } from "node:crypto";

import {
  STATEMENTS_BUCKET,
  checkStatementBytes,
  type StatementExt,
} from "@/lib/billing/statement-files";
import { MAX_STATEMENT_COLUMNS } from "@/lib/billing/statement-format";
import { decodeCsvBytes, parseCsv } from "@/server/people/import/csv";
import { readXlsxRows } from "@/server/people/import/xlsx";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * Reading an uploaded statement (slice 6.4). The browser put the file in the private
 * bank-statements bucket at {organisation_id}/{account_id}/{import_id}.{ext} with a token for
 * that one path; the server reads it back with the secret key, checks its bytes (magic bytes, size,
 * an Excel archive's expanded size through the people import's zip guard) and returns its cells as
 * text. Excel values only (formulas are never evaluated), numbers as the exact digits stored.
 *
 * Nothing here logs: a failure is named by its kind only, never by a path, a cell or the bytes.
 */

export function statementPath(
  organisationId: string,
  accountId: string,
  importId: string,
  ext: StatementExt,
): string {
  return `${organisationId}/${accountId}/${importId}.${ext}`;
}

export interface StatementFile {
  bytes: number;
  sha256: string;
  rows: string[][];
  /** Excel only: which cells were number cells. */
  numeric?: boolean[][];
}

export type StatementFileResult =
  { ok: true; file: StatementFile } | { ok: false; missing: boolean; message: string };

/** Excel's own limit is far wider; a statement never needs more. Longer rows are cut. */
function trimRows(rows: string[][]): string[][] {
  return rows.map((row) => row.slice(0, MAX_STATEMENT_COLUMNS));
}

export async function readStatementFile(
  path: string,
  ext: StatementExt,
): Promise<StatementFileResult> {
  const download = await createAdminSupabase().storage.from(STATEMENTS_BUCKET).download(path);
  if (download.error || !download.data) {
    return {
      ok: false,
      missing: true,
      message: "The statement didn't arrive. Choose the file again.",
    };
  }
  const bytes = new Uint8Array(await download.data.arrayBuffer());
  const check = checkStatementBytes(bytes, ext);
  if (!check.ok) return { ok: false, missing: false, message: check.message };
  const sha256 = createHash("sha256").update(bytes).digest("hex");

  if (ext === "xlsx") {
    const read = await readXlsxRows(bytes, { keepTime: true });
    if (!read.ok) {
      return {
        ok: false,
        missing: false,
        message:
          read.reason === "too_large"
            ? "This Excel file is too large once opened. Export a shorter period."
            : "We couldn't read this Excel file. Save it again as .xlsx, or export it as CSV.",
      };
    }
    return {
      ok: true,
      file: {
        bytes: bytes.byteLength,
        sha256,
        rows: trimRows(read.rows),
        numeric: read.numeric.map((row) => row.slice(0, MAX_STATEMENT_COLUMNS)),
      },
    };
  }

  const parsed = parseCsv(decodeCsvBytes(bytes));
  if (!parsed.ok) {
    return {
      ok: false,
      missing: false,
      message: `Row ${parsed.rowNumber} opens a quote that is never closed. Export the statement again.`,
    };
  }
  return { ok: true, file: { bytes: bytes.byteLength, sha256, rows: trimRows(parsed.rows) } };
}

/** Deletes an upload that won't be imported. A failure is left for the daily sweep. */
export async function deleteStatementUpload(path: string): Promise<void> {
  try {
    const { error } = await createAdminSupabase().storage.from(STATEMENTS_BUCKET).remove([path]);
    if (error) throw error;
  } catch (cause) {
    console.error(
      "bank_statements.cleanup_failed:",
      cause instanceof Error ? cause.name : "unknown error",
    );
  }
}
