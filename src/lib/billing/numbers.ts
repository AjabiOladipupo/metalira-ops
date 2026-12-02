/**
 * Document numbers and the narration number finder (slice 6.0; docs/PHASE_6.md decision 1 and
 * "Choices made in this plan"). Pure.
 *
 * - Invoices are `INV-` and at least four digits (`INV-0001`, then `INV-10000` past 9,999), one
 *   continuous sequence per company, never reset. Credit notes `CN-0001` and receipts `RCT-0001`
 *   have their own sequences. The database gives the numbers (`private.next_billing_number`,
 *   which formats them the same way); this file formats, parses and finds them.
 * - Narrations are matched on a normalised copy (upper case; runs of spaces, slashes and dashes
 *   folded). The invoice number matches "INV-0412", "INV 0412", "INV0412", "INV-412" and
 *   "inv/0412", and never as part of a longer number ("INV-04125" is INV-4125, not INV-0412).
 */

export const BILLING_SEQUENCE_KINDS = ["invoice", "credit_note", "receipt"] as const;
export type BillingSequenceKind = (typeof BILLING_SEQUENCE_KINDS)[number];

export const DOCUMENT_PREFIXES: Record<BillingSequenceKind, string> = {
  invoice: "INV",
  credit_note: "CN",
  receipt: "RCT",
};

export const BILLING_SEQUENCE_LABELS: Record<BillingSequenceKind, string> = {
  invoice: "Invoices",
  credit_note: "Credit notes",
  receipt: "Receipts",
};

/** The largest number a sequence gives (the database checks the same). */
export const MAX_DOCUMENT_NUMBER = 999_999_999;

function assertNumber(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_DOCUMENT_NUMBER) {
    throw new RangeError(`Not a document number: ${value}`);
  }
}

/** `INV-0412`, `CN-0001`, `RCT-10000`: the prefix and at least four digits. */
export function formatDocumentNumber(kind: BillingSequenceKind, value: number): string {
  assertNumber(value);
  return `${DOCUMENT_PREFIXES[kind]}-${String(value).padStart(4, "0")}`;
}

/** `formatDocumentNumber("invoice", n)`. */
export function formatInvoiceNumber(value: number): string {
  return formatDocumentNumber("invoice", value);
}

/**
 * Parses a document number as the app prints it (`INV-0412`; case and the dash are forgiven:
 * "inv 412"). Returns null for anything else.
 */
export function parseDocumentNumber(
  text: string,
): { kind: BillingSequenceKind; value: number } | null {
  const match = /^\s*(INV|CN|RCT)[\s\-/]*(\d{1,9})\s*$/i.exec(text);
  if (!match) return null;
  const prefix = (match[1] ?? "").toUpperCase();
  const value = Number(match[2]);
  if (value < 1) return null;
  const kind = BILLING_SEQUENCE_KINDS.find((k) => DOCUMENT_PREFIXES[k] === prefix);
  return kind ? { kind, value } : null;
}

/**
 * Runs folded to one space: whitespace including no-break spaces (U+00A0, U+202F, U+FEFF…),
 * backslashes, underscores, dots and dashes. The SQL twin folds the same characters after
 * NFKC (money review H1: a no-break space must not hide a second invoice number).
 */
const NARRATION_FOLD =
  /[\s\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF\\_.\u2010-\u2015-]+/gu;
const NARRATION_FOLD_WITH_SLASH =
  /[/\s\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF\\_.\u2010-\u2015-]+/gu;

/**
 * The narration as it is matched: upper case, and every run of whitespace, slashes, dashes,
 * underscores and dots folded to one space, trimmed. "inv/0412 -- Coastline" gives
 * "INV 0412 COASTLINE".
 */
export function normaliseNarration(text: string): string {
  return text.normalize("NFKC").toUpperCase().replace(NARRATION_FOLD_WITH_SLASH, " ").trim();
}

/**
 * The narration as lists of numbers are read: like `normaliseNarration`, but the list separators
 * "/", "," "&" and "+" are kept (with no spaces around them), so "INV 0412/0413" still shows it
 * lists two invoices.
 */
function listText(text: string): string {
  return text
    .normalize("NFKC")
    .toUpperCase()
    .replace(NARRATION_FOLD, " ")
    .replace(/ ?([/,&+]) ?/g, "$1")
    .trim();
}

/**
 * One mention of invoice numbers: INV (not the end of a longer word), an optional space or slash,
 * 1 to 9 digits not running on into more digits, then any list of further numbers joined by "/",
 * ",", "&", "+" or " AND ", each with or without its own INV ("INV 0412/0413", "INV-0412, 0413",
 * "INV0412 & INV0413"), or numbers of 3 to 9 digits after a plain space ("INV 0412 0413"). The
 * text is NFKC-normalised and no-break spaces fold like spaces, exactly as the SQL twin does
 * (money review H1). Slice 6.5 added the lists: 6.0 found only 412 in "INV 0412/0413", which
 * would have let a transfer for two invoices auto-confirm against one. The SQL twin is
 * `private.invoice_numbers_in` (migration 20261127160000_payments_matching.sql).
 */
const INVOICE_MENTION =
  /(?<![A-Z0-9])INV[ /]?\d{1,9}(?!\d)(?:(?:[/,&+]| AND )(?:INV[ /]?)?\d{1,9}(?!\d)| \d{3,9}(?!\d))*/g;

/**
 * The invoice numbers in a narration, each once, in the order they first appear. "INV" must not
 * be the end of a longer word ("XINV0412" names none) and the digits must not run on into more
 * digits. A list after one INV names every number in it ("INV 0412/0413" names 412 and 413); a
 * number after a plain space does not ("INV 0412 30 OCT" names 412 only).
 */
export function findInvoiceNumbers(narration: string): number[] {
  const text = listText(narration);
  const found: number[] = [];
  for (const mention of text.matchAll(INVOICE_MENTION)) {
    for (const digits of mention[0].matchAll(/\d{1,9}/g)) {
      const value = Number(digits[0]);
      if (value >= 1 && !found.includes(value)) found.push(value);
    }
  }
  return found;
}

/** True when `value` is the only invoice number in the narration (the exact-match rule). */
export function narrationNamesOnly(narration: string, value: number): boolean {
  const found = findInvoiceNumbers(narration);
  return found.length === 1 && found[0] === value;
}
