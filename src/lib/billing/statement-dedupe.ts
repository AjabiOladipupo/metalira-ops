import { createHash } from "node:crypto";

import type { ParsedLine } from "./statement-parse";

/**
 * Line identity for de-duplicating statement imports (slice 6.4; docs/PHASE_6.md decision 24).
 * Pure; server and tests only (it uses node:crypto).
 *
 * `line_hash` = SHA-256 of the account id, the value date, the signed amount in kobo, the running
 * balance in kobo (or empty), the bank's reference (or empty) and the occurrence: the line's
 * place among the file's rows that are otherwise identical on those values. Two genuine equal
 * credits on one day both survive (occurrences 1 and 2); the same rows exported again hash the
 * same and are skipped.
 *
 * Slice 6.4c: a row split into its transaction and its bank charge is identified as the row in
 * the file. The row's identity is the sum of its lines' signed amounts (the settlement amount) and
 * its balance after (the charge line's), its occurrence is counted among rows, and each part's
 * hash is SHA-256 of the row's hash, `|` and the part (`main` or `charge`). A row with no charge
 * hashes exactly as before 6.4c, so it still meets the same row imported earlier.
 *
 * The database works both out again from the lines it is given
 * (`private.statement_lines_from_json`, migration 20261127120000) and never trusts these; this
 * twin gives the preview and the tests the same answer. The narration is not in the hash (banks
 * shorten or reword it between channels); the database alone compares it, to spot suspected
 * duplicates (`private.statement_narrations_alike`).
 */

export interface HashedLine extends ParsedLine {
  occurrence: number;
  lineHash: string;
  /**
   * The hash of the row the line came from (its own hash for a whole line). A split part counts
   * as already imported when a whole line with this hash exists: the row stored by 6.4b.
   */
  rowHash: string;
}

function signedKobo(line: Pick<ParsedLine, "direction" | "amountKobo">): bigint {
  return line.direction === "credit" ? line.amountKobo : -line.amountKobo;
}

function identity(line: ParsedLine): string {
  return [
    line.valueDate,
    signedKobo(line).toString(),
    line.balanceKobo === null ? "" : line.balanceKobo.toString(),
    line.bankReference ?? "",
  ].join("|");
}

export function lineHash(accountId: string, line: ParsedLine, occurrence: number): string {
  return createHash("sha256")
    .update(`${accountId.toLowerCase()}|${identity(line)}|${occurrence}`, "utf8")
    .digest("hex");
}

/** A split part's hash: SHA-256 of its row's hash, `|` and the part. */
export function partHash(rowHash: string, part: "main" | "charge"): string {
  return createHash("sha256").update(`${rowHash}|${part}`, "utf8").digest("hex");
}

/** The row in the file that a row's lines came from: settlement amount and balance after. */
function rowOf(lines: readonly ParsedLine[]): ParsedLine {
  const first = lines[0]!;
  if (lines.length === 1) return first;
  const net = lines.reduce((sum, l) => sum + signedKobo(l), 0n);
  const charge = lines.find((l) => l.part === "charge") ?? lines[lines.length - 1]!;
  return {
    ...first,
    direction: net >= 0n ? "credit" : "debit",
    amountKobo: net >= 0n ? net : -net,
    balanceKobo: charge.balanceKobo,
  };
}

/** Numbers otherwise identical rows in file order and hashes every line. */
export function hashStatementLines(accountId: string, lines: readonly ParsedLine[]): HashedLine[] {
  const byRow = new Map<number, ParsedLine[]>();
  for (const line of lines) byRow.set(line.row, [...(byRow.get(line.row) ?? []), line]);
  const seen = new Map<string, number>();
  return [...byRow.entries()]
    .sort(([a], [b]) => a - b)
    .flatMap(([, parts]) => {
      const row = rowOf(parts);
      const key = identity(row);
      const occurrence = (seen.get(key) ?? 0) + 1;
      seen.set(key, occurrence);
      const rowHash = lineHash(accountId, row, occurrence);
      return parts.map((line) => ({
        ...line,
        occurrence,
        rowHash,
        lineHash:
          line.part === "main" || line.part === "charge" ? partHash(rowHash, line.part) : rowHash,
      }));
    });
}
