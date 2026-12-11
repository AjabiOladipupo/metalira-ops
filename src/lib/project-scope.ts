import { hasLongNumber } from "@/lib/incidents";
import { hasPersonalNumber } from "@/lib/personal-number";

/**
 * Project scope and change control (slice 8.2, docs/PHASE_8.md "What 8.2 built"; migration
 * 20261211120000_project_scope.sql). Plain data and pure helpers shared by the server and the
 * pages. No amounts: costing goes on the budget (8.4).
 */

/** The four parts of a scope statement, in the order the page shows them. */
export const SCOPE_PARTS = ["deliverables", "inScope", "outOfScope", "acceptanceCriteria"] as const;
export type ScopePart = (typeof SCOPE_PARTS)[number];

export const SCOPE_PART_LABELS: Record<ScopePart, string> = {
  deliverables: "Deliverables",
  inScope: "In scope",
  outOfScope: "Out of scope",
  acceptanceCriteria: "Acceptance criteria",
};

export const SCOPE_PART_HINTS: Record<ScopePart, string> = {
  deliverables: "What the project hands over. One per line.",
  inScope: "Work the project covers.",
  outOfScope: "Work it doesn't cover, so nobody assumes it.",
  acceptanceCriteria: "How the client or owner checks it's done.",
};

/** The most characters in one part of the statement. */
export const MAX_SCOPE_PART = 4000;
/** The most characters in a change's summary, and in its reason or impact note. */
export const MAX_SCOPE_SUMMARY = 500;
export const MAX_SCOPE_NOTE = 1000;
/** The most change requests waiting on one project. */
export const MAX_SCOPE_CHANGES_WAITING = 20;

export const SCOPE_DECISIONS = ["approved", "rejected", "withdrawn"] as const;
export type ScopeDecision = (typeof SCOPE_DECISIONS)[number];

export const SCOPE_DECISION_LABELS: Record<ScopeDecision | "waiting", string> = {
  waiting: "Waiting",
  approved: "Approved",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
};

export function isScopeDecision(value: unknown): value is ScopeDecision {
  return typeof value === "string" && (SCOPE_DECISIONS as readonly string[]).includes(value);
}

/**
 * Multi-line text as the database's private.project_scope_text keeps it: NFKC first (review L1,
 * L2: fullwidth digits, signs and letters become plain ones), line breaks kept (at most one blank
 * line in a row), tabs and runs of spaces made one space, trimmed. Pure.
 */
export function normaliseScopeText(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/\r\n?/g, "\n")
    .replace(/[\t ]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^[ \n]+|[ \n]+$/g, "");
}

const CONTROL = /[\p{Cc}<>]/u;
const WEB = /(:\/\/|www\.)/i;
/**
 * Amounts (review L1), the same three rules as the database's private.project_scope_text:
 * 1. a currency sign or word: ₦, $, £, €, NGN, USD, naira, kobo, dollar or dollars;
 * 2. a capital N right before digits, with at most one space (N2,500,000, N 2.5m);
 * 3. money shorthand on a number: k written on it (50k), or million, billion or bn on it or after
 *    one space (2.5 million, 3bn).
 * A bare m is a length (3 m of cable, 40m fence), never money; quantities and dates (40 doors,
 * 15/01/2027, 5kg) are fine.
 */
const AMOUNT_RULES: readonly RegExp[] = [
  /(₦|[$£€]|\b(ngn|usd|naira|kobo|dollars?)\b)/i,
  /(^|[^\p{L}\p{N}])N ?[0-9]/u,
  /[0-9]( ?(million|billion|bn)|k)\b/i,
];

/** Whether text holds an amount by the three rules above (after NFKC). Pure. */
export function hasAmount(raw: string): boolean {
  const text = raw.normalize("NFKC");
  return AMOUNT_RULES.some((rule) => rule.test(text));
}

export const SCOPE_AMOUNT_MESSAGE =
  "Leave amounts out of the scope. Costing goes on the project's budget.";

/** Why a piece of scope text is refused, or null when it is fine (after normalising). Pure. */
export function scopeTextProblem(raw: string): string | null {
  const text = raw.normalize("NFKC");
  if (CONTROL.test(text.replace(/\n/g, " "))) return "Remove the special characters";
  if (WEB.test(text)) return "Leave out web addresses";
  // Review L2: also 10 or more digits joined by spaces, dots, slashes, brackets, commas, low
  // lines or dashes, as incident text (the database's private.incident_long_number_pattern).
  if (hasPersonalNumber(text) || hasLongNumber(text))
    return "Leave personal numbers out (10 or more digits, or an RSA PIN)";
  if (AMOUNT_RULES.some((rule) => rule.test(text))) return SCOPE_AMOUNT_MESSAGE;
  return null;
}

export interface ScopeStatement {
  deliverables: string;
  inScope: string | null;
  outOfScope: string | null;
  acceptanceCriteria: string | null;
}

/** Whether two statements say the same thing part by part. Pure. */
export function sameScope(a: ScopeStatement, b: ScopeStatement): boolean {
  return SCOPE_PARTS.every((p) => (a[p] ?? null) === (b[p] ?? null));
}

/** The parts that differ between two statements, in page order. Pure. */
export function changedScopeParts(from: ScopeStatement, to: ScopeStatement): ScopePart[] {
  return SCOPE_PARTS.filter((p) => (from[p] ?? null) !== (to[p] ?? null));
}
