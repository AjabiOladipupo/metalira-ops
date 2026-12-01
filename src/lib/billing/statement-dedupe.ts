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
 * The database works both out again from the lines it is given
 * (`private.statement_lines_from_json`, migration 20261127120000) and never trusts these; this
 * twin gives the preview and the tests the same answer. The narration is not in the hash (banks
 * shorten or reword it between channels); it is used only to spot suspected duplicates.
 */

export interface HashedLine extends ParsedLine {
  occurrence: number;
  lineHash: string;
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

/** Numbers otherwise identical rows in file order and hashes every line. */
export function hashStatementLines(accountId: string, lines: readonly ParsedLine[]): HashedLine[] {
  const seen = new Map<string, number>();
  return [...lines]
    .sort((a, b) => a.row - b.row)
    .map((line) => {
      const key = identity(line);
      const occurrence = (seen.get(key) ?? 0) + 1;
      seen.set(key, occurrence);
      return { ...line, occurrence, lineHash: lineHash(accountId, line, occurrence) };
    });
}

/**
 * The narration as compared for suspected duplicates: upper case, with runs of spaces, slashes
 * and dashes folded to one space. Mirrors `private.statement_narration_key`.
 */
export function narrationKey(narration: string): string {
  return narration
    .toUpperCase()
    .replace(/[\s/\\-]+/g, " ")
    .trim();
}
