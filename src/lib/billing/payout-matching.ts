/**
 * Payroll payout debits (slice 6.9; docs/PHASE_6.md decision 26). Pure: no database, no clock.
 * The SQL twin is `private.payout_exact_target` (supabase/migrations/20261127140000_payout_debits.sql),
 * which the server's automatic step uses; this module scores the same rule for the Money out
 * screen's Suggested list and the tests, and says why in plain English.
 *
 * Candidates (what a debit may have paid), as `public.payout_match_candidates` returns them:
 *   batch_total       a released run's active bank file, while none of its items is matched
 *   supplement_total  a confirmed supplementary file, likewise
 *   item              a pending item of such a bank file
 *   supplement_item   a pending item of a confirmed supplementary file
 *   outside_file      a left-out payslip still owed: a person may say a debit paid it, never auto
 *
 * For a debit of amount A on value date D, with every candidate whose amount is A:
 *   one file total, D within 10 days after that file was made, and nothing else of amount A but
 *   that file's own items                                                      exact: the file
 *   no file total; exactly one candidate has its staff ID in the narration (else exactly one has
 *   the file's "Salary Oct 2026" reference); it is an item in a file; D in the window
 *                                                                              exact: the item
 *   anything else of amount A                                                  suggested
 *   nothing of amount A                                                        none
 * Two debits of one import that would pay the same file or item are both demoted to suggested.
 *
 * Narrations may name workers and hold account numbers: this module reads them to look for a
 * token and never returns them.
 */

import { addDays, formatDate } from "@/lib/dates";
import { formatNaira, type Kobo } from "@/lib/money";

export const PAYOUT_WINDOW_DAYS = 10;
export const PAYOUT_RULE_VERSION = "payout_exact_v1";

export const PAYOUT_BASES = [
  "batch_total",
  "supplement_total",
  "item",
  "supplement_item",
  "outside_file",
] as const;
export type PayoutBasis = (typeof PAYOUT_BASES)[number];

/** The bases a person (or the server) confirms through `confirm_payout_match`. */
export type ConfirmableBasis = Exclude<PayoutBasis, "outside_file">;

const TOTALS: ReadonlySet<PayoutBasis> = new Set(["batch_total", "supplement_total"]);
const FILE_ITEMS: ReadonlySet<PayoutBasis> = new Set(["item", "supplement_item"]);

export const isTotal = (basis: PayoutBasis) => TOTALS.has(basis);
export const isFileItem = (basis: PayoutBasis) => FILE_ITEMS.has(basis);

export interface PayoutCandidate {
  basis: PayoutBasis;
  /** The batch, supplementary file, item or supplementary item id. */
  targetId: string;
  /** The bank file or supplementary file the target belongs to (itself for a total). */
  fileId: string;
  runId: string;
  amountKobo: Kobo;
  /** The day the file was made, in Lagos (`YYYY-MM-DD`). */
  madeOn: string;
  /** The run's period end (`YYYY-MM-DD`): its month names the file ("Salary Oct 2026"). */
  periodEnd: string;
  offCycle: boolean;
  /** Items only. */
  staffId: string | null;
  workerName: string | null;
  /** Workers a total pays; 1 for an item. */
  itemCount: number;
}

export interface PayoutDebit {
  id: string;
  valueDate: string;
  amountKobo: Kobo;
  narration: string;
}

export type PayoutProposal =
  | { level: "exact"; target: PayoutCandidate; reason: string }
  | { level: "suggested"; candidates: PayoutCandidate[]; reason: string }
  | { level: "none"; reason: string };

/** As `private.statement_narration_key`: upper case, runs of spaces, slashes and dashes folded. */
export function narrationKey(text: string): string {
  return text
    .toUpperCase()
    .replace(/[\s/\\-]+/g, " ")
    .trim();
}

const padded = (narration: string) => ` ${narrationKey(narration)} `;

/** Whether the padded narration key holds `token` as whole words (`private.payout_token_in`). */
function tokenIn(paddedKey: string, token: string): boolean {
  const key = narrationKey(token);
  return key.length > 0 && paddedKey.includes(` ${key} `);
}

/** A staff ID in a narration: "MLS-0001" as "MLS 0001" or "MLS0001". */
export function staffIdIn(narration: string, staffId: string | null): boolean {
  if (!staffId) return false;
  const key = padded(narration);
  return tokenIn(key, staffId) || tokenIn(key, narrationKey(staffId).replace(/ /g, ""));
}

const SHORT = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const LONG = [
  "JANUARY",
  "FEBRUARY",
  "MARCH",
  "APRIL",
  "MAY",
  "JUNE",
  "JULY",
  "AUGUST",
  "SEPTEMBER",
  "OCTOBER",
  "NOVEMBER",
  "DECEMBER",
];

/** "SALARY OCT 2026" and "SALARY OCTOBER 2026" ("OFF CYCLE …" for an off-cycle run). */
export function fileReferences(periodEnd: string, offCycle: boolean): string[] {
  const [year, month] = periodEnd.split("-");
  const m = Number(month) - 1;
  const what = offCycle ? "OFF CYCLE" : "SALARY";
  return [`${what} ${SHORT[m]} ${year}`, `${what} ${LONG[m]} ${year}`];
}

export function fileReferenceIn(narration: string, periodEnd: string, offCycle: boolean): boolean {
  const key = padded(narration);
  return fileReferences(periodEnd, offCycle).some((ref) => tokenIn(key, ref));
}

/** Whether a debit on `valueDate` falls within 10 days after the file was made (inclusive). */
export function inPayoutWindow(valueDate: string, madeOn: string): boolean {
  return valueDate >= madeOn && valueDate <= addDays(madeOn, PAYOUT_WINDOW_DAYS);
}

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** "the October 2026 bank file", "the October 2026 supplementary file", "Musa Ibrahim's pay". */
export function describeCandidate(c: PayoutCandidate): string {
  const [year, month] = c.periodEnd.split("-");
  const period = `${MONTH_NAMES[Number(month) - 1]} ${year}${c.offCycle ? " off-cycle" : ""}`;
  switch (c.basis) {
    case "batch_total":
      return `the ${period} bank file (${c.itemCount} ${c.itemCount === 1 ? "worker" : "workers"})`;
    case "supplement_total":
      return `the ${period} supplementary file (${c.itemCount} ${c.itemCount === 1 ? "worker" : "workers"})`;
    case "item":
      return `${c.workerName ?? "A worker"}'s pay in the ${period} bank file`;
    case "supplement_item":
      return `${c.workerName ?? "A worker"}'s pay in the ${period} supplementary file`;
    case "outside_file":
      return `${c.workerName ?? "A worker"}'s ${period} pay, left out of the bank file`;
  }
}

const daysAfter = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

function windowNote(debit: PayoutDebit, c: PayoutCandidate): string {
  const days = daysAfter(c.madeOn, debit.valueDate);
  if (days < 0)
    return `the debit is ${-days} ${-days === 1 ? "day" : "days"} before the file was made`;
  return `the debit is ${days} ${days === 1 ? "day" : "days"} after the file was made`;
}

/** Scores one debit against the open candidates (decision 26). */
export function scorePayoutDebit(
  debit: PayoutDebit,
  candidates: readonly PayoutCandidate[],
): PayoutProposal {
  const same = candidates.filter((c) => c.amountKobo === debit.amountKobo);
  const amount = formatNaira(debit.amountKobo);
  if (same.length === 0) {
    return { level: "none", reason: `No bank file, worker or left-out payslip of ${amount}.` };
  }
  const suggest = (reason: string): PayoutProposal => ({
    level: "suggested",
    candidates: same,
    reason,
  });

  const totals = same.filter((c) => isTotal(c.basis));
  if (totals.length > 1) {
    return suggest(`${totals.length} bank files total ${amount}: choose the one this debit paid.`);
  }
  if (totals.length === 1) {
    const total = totals[0]!;
    const others = same.filter(
      (c) => c !== total && !(isFileItem(c.basis) && c.fileId === total.fileId),
    );
    if (others.length > 0) {
      return suggest(
        `Equals ${describeCandidate(total)}, and ${others.length} other ${others.length === 1 ? "payment" : "payments"} of the same amount.`,
      );
    }
    if (!inPayoutWindow(debit.valueDate, total.madeOn)) {
      return suggest(
        `Equals ${describeCandidate(total)}, but ${windowNote(debit, total)} (exact matches are within ${PAYOUT_WINDOW_DAYS} days).`,
      );
    }
    return {
      level: "exact",
      target: total,
      reason: `Equals ${describeCandidate(total)}; ${windowNote(debit, total)}.`,
    };
  }

  // No file total: one candidate named by staff ID, else by the file's reference.
  const byStaff = same.filter((c) => staffIdIn(debit.narration, c.staffId));
  let one: PayoutCandidate | undefined;
  let how = "";
  if (byStaff.length > 1) {
    return suggest(`${byStaff.length} payments of ${amount} carry a staff ID in the narration.`);
  }
  if (byStaff.length === 1) {
    one = byStaff[0];
    how = "its staff ID is in the narration";
  } else {
    const byRef = same.filter((c) => fileReferenceIn(debit.narration, c.periodEnd, c.offCycle));
    if (byRef.length === 1) {
      one = byRef[0];
      how = "the file's reference is in the narration";
    } else if (byRef.length > 1) {
      return suggest(`${byRef.length} payments of ${amount} in the same pay period.`);
    }
  }
  if (!one) {
    return suggest(
      same.length === 1
        ? `Equals ${describeCandidate(same[0]!)}; no staff ID or file reference in the narration.`
        : `${same.length} payments of ${amount}; no staff ID or file reference in the narration.`,
    );
  }
  if (one.basis === "outside_file") {
    return suggest(
      `Equals ${describeCandidate(one)}: if this debit paid it, record it as paid outside the file.`,
    );
  }
  if (!inPayoutWindow(debit.valueDate, one.madeOn)) {
    return suggest(
      `Equals ${describeCandidate(one)}, but ${windowNote(debit, one)} (exact matches are within ${PAYOUT_WINDOW_DAYS} days).`,
    );
  }
  return {
    level: "exact",
    target: one,
    reason: `Equals ${describeCandidate(one)}; ${how}; ${windowNote(debit, one)}.`,
  };
}

/** Whether two exact proposals would pay the same file or the same item. */
function overlaps(a: PayoutCandidate, b: PayoutCandidate): boolean {
  if (a.targetId === b.targetId) return true;
  return a.fileId === b.fileId && (isTotal(a.basis) || isTotal(b.basis));
}

/**
 * Scores the debits of one import together, as `private.auto_match_payout_debits` does: an exact
 * match that another debit of the import would also take is demoted to suggested.
 */
export function proposePayoutMatches(
  debits: readonly PayoutDebit[],
  candidates: readonly PayoutCandidate[],
): Map<string, PayoutProposal> {
  const scored = new Map(debits.map((d) => [d.id, scorePayoutDebit(d, candidates)] as const));
  const exact = [...scored].filter(
    (e): e is [string, Extract<PayoutProposal, { level: "exact" }>] => e[1].level === "exact",
  );
  for (const [id, proposal] of exact) {
    const clash = exact.some(([other, p]) => other !== id && overlaps(proposal.target, p.target));
    if (clash) {
      scored.set(id, {
        level: "suggested",
        candidates: [proposal.target],
        reason: `Another debit in this statement also equals ${describeCandidate(proposal.target)}: choose which one paid it.`,
      });
    }
  }
  return scored;
}

/** "Matched to the statement on 23 Oct 2026". */
export function matchedNote(valueDate: string): string {
  return `Matched to the statement on ${formatDate(valueDate)}`;
}
