/**
 * Numbers written inside free text with separators between the digits ("0123 456 789", "0803-123-
 * 4567", "(0803) 123 4567"), shared by Lira's result cleaner (src/server/lira/clean.ts, slice L2.9)
 * and the Sentry scrubber (src/lib/observability/scrub.ts, slice 9.0). Pure and free of Node-only
 * imports: the browser's Sentry config uses it too.
 */

/**
 * A run of digits inside text with phone-style separators between them (spaces, dots, dashes,
 * brackets, slashes; at most two in a row), not right after another digit. Letters before it
 * don't protect it ("NIN12345678901", "a/c0123456789").
 */
export const DIGIT_RUN = /(?<!\d)\+?\(?\d(?:[\s.\-()/]{0,2}\d)+\)?/g;

/** Kept out of a digit scan and put back: ids (UUIDs), ISO dates and times, naira amounts. */
export const PROTECTED_IN_TEXT =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?|₦\s?[\d,]+(?:\.\d{1,2})?/gi;

// Private-use characters around a letters-only index: the placeholder holds no digit.
const MARK_OPEN = "";
const MARK_CLOSE = "";

/** An index as letters (a, b, … z, ba …), so a placeholder holds no digit. */
function letters(n: number): string {
  let out = "";
  let i = n;
  do {
    out = String.fromCharCode(97 + (i % 26)) + out;
    i = Math.floor(i / 26);
  } while (i > 0);
  return out;
}

/**
 * Runs `scan` over `text` with its ids, ISO dates and naira amounts set aside as placeholders,
 * then puts them back.
 */
export function scanOutsideProtected(text: string, scan: (marked: string) => string): string {
  const kept: string[] = [];
  const marked = text.replace(PROTECTED_IN_TEXT, (m) => {
    kept.push(m);
    return `${MARK_OPEN}${letters(kept.length - 1)}${MARK_CLOSE}`;
  });
  return scan(marked).replace(
    new RegExp(`${MARK_OPEN}([a-z]+)${MARK_CLOSE}`, "g"),
    (_m, code: string) => {
      let n = 0;
      for (const ch of code) n = n * 26 + (ch.charCodeAt(0) - 97);
      return kept[n] ?? "";
    },
  );
}

/** How many digits a run holds. */
export function digitCount(run: string): number {
  return run.replace(/\D/g, "").length;
}
