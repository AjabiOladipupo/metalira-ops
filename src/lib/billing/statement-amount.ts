/**
 * Strict statement amounts (slice 6.4; docs/PHASE_6.md decision 23). Isomorphic and pure.
 *
 * A bank statement amount becomes integer kobo (`bigint`) straight from its text, digit by
 * digit. Nothing here goes through a JavaScript `number`, and `parseNairaToKobo` is never used:
 * statement cells follow the bank's layout, not what a person types into a form.
 *
 * Accepted text (after trimming spaces):
 * - digits with an optional point and one or two decimals: `1234567.89`, `1234567.8`, `1234`;
 * - the same with thousands grouped by commas in threes: `1,234,567.89`;
 * - an explicit sign in front: `-1234`, `+1,234.00`;
 * - or brackets for a negative: `(1,234.00)`, spaces inside the brackets allowed.
 * Everything else is refused: currency signs or codes, spaces inside the number, other
 * groupings (`1,23,456`), a bare point (`.5`, `12.`), three decimals, exponents, `CR`/`DR`
 * suffixes (map a DR/CR column instead), two signs, or a sign inside brackets.
 *
 * Excel number cells reach us as the exact digits stored in the file (src/server/people/import/
 * xlsx.ts never converts them). They are taken only when those digits are already an exact
 * amount: an optional minus, digits, and at most two decimals. A cell stored as
 * `417779.99999999994` or `1.5E-2` is refused as inexact, so the person exports it as text or CSV.
 */

export type StatementAmountProblem = "empty" | "format" | "range" | "inexact";

export type StatementAmountResult =
  { ok: true; kobo: bigint } | { ok: false; problem: StatementAmountProblem };

/** ₦1 trillion in kobo: far below `bigint` limits, and catches a column of account numbers. */
export const MAX_STATEMENT_AMOUNT_KOBO = 100_000_000_000_000n;

const PLAIN = /^[0-9]+$/;
const GROUPED = /^[1-9][0-9]{0,2}(,[0-9]{3})+$/;
const XLSX_EXACT = /^(-?)([0-9]+)(?:\.([0-9]{1,2}))?$/;

function toKoboText(integer: string, fraction: string | undefined): bigint {
  const whole = BigInt(integer.replaceAll(",", ""));
  const decimals = BigInt((fraction ?? "").padEnd(2, "0"));
  return whole * 100n + decimals;
}

function inRange(kobo: bigint): StatementAmountResult {
  const size = kobo < 0n ? -kobo : kobo;
  if (size > MAX_STATEMENT_AMOUNT_KOBO) return { ok: false, problem: "range" };
  // `-0.00` is zero, never a negative zero.
  return { ok: true, kobo: size === 0n ? 0n : kobo };
}

/** Parses a statement amount written as text (any CSV cell, or an Excel text cell). */
export function parseStatementAmount(text: string): StatementAmountResult {
  let body = text.trim();
  if (body === "") return { ok: false, problem: "empty" };

  let negative = false;
  if (body.startsWith("(") || body.endsWith(")")) {
    if (!(body.startsWith("(") && body.endsWith(")"))) return { ok: false, problem: "format" };
    body = body.slice(1, -1).trim();
    negative = true;
  } else if (body.startsWith("-") || body.startsWith("+")) {
    negative = body.startsWith("-");
    body = body.slice(1);
  }
  if (body === "") return { ok: false, problem: "format" };

  const point = body.indexOf(".");
  const integer = point === -1 ? body : body.slice(0, point);
  const fraction = point === -1 ? undefined : body.slice(point + 1);
  if (fraction !== undefined && !/^[0-9]{1,2}$/.test(fraction)) {
    return { ok: false, problem: "format" };
  }
  if (!(PLAIN.test(integer) || GROUPED.test(integer))) return { ok: false, problem: "format" };
  // Sixteen digits is far past the cap; stop before building a huge bigint.
  if (integer.replaceAll(",", "").length > 16) return { ok: false, problem: "range" };

  const kobo = toKoboText(integer, fraction);
  return inRange(negative ? -kobo : kobo);
}

/**
 * Parses an Excel number cell from the exact digits stored in the file. Only an exact amount
 * (at most two decimals, no exponent) is taken; anything else is `inexact`.
 */
export function parseXlsxNumberAmount(stored: string): StatementAmountResult {
  const raw = stored.trim();
  if (raw === "") return { ok: false, problem: "empty" };
  const match = XLSX_EXACT.exec(raw);
  if (!match) return { ok: false, problem: "inexact" };
  const [, sign, integer = "", fraction] = match;
  if (integer.length > 16) return { ok: false, problem: "range" };
  const kobo = toKoboText(integer, fraction);
  return inRange(sign === "-" ? -kobo : kobo);
}
