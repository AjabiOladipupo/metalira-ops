/**
 * Invoice settlement, worked out on read (slice 6.5; docs/PHASE_6.md "Settlement (6.5 onwards)",
 * decision 10 and the accountant's answers of 1 Dec 2026). Pure. The SQL twin is the view
 * `public.invoice_balances` (migration 20261127160000_payments_matching.sql).
 *
 * - outstanding = total − cash allocated − WHT recorded − VAT withheld − credit notes + what the
 *   credit notes released (slice 6.7: the part of a credit note beyond what the invoice still
 *   owed, kept as WHT or VAT withheld or moved to the client's credit). Reversing allocations are
 *   stored with negative amounts, so plain sums net them out.
 * - status: Credited (credit notes cover the total), Paid (outstanding 0), Part paid
 *   (0 < outstanding < total), Unpaid (outstanding = total); Overdue when outstanding > 0 and
 *   today is after the due date.
 * - WHT variance (the accountant): a WHT difference never blocks a match. Once a person settles
 *   an invoice with WHT recorded that differs from the expected WHT, the invoice is Paid with a
 *   "WHT variance" flag showing the exact shortfall (negative) or excess (positive).
 * - Learning `deducts_wht` (decision 11): a client expected to deduct WHT that settles an
 *   invoice with no WHT recorded is flagged ("Paid INV-0412 in full without WHT"); the app never
 *   switches the setting itself.
 */

import { formatNaira, type Kobo } from "@/lib/money";

export const SETTLEMENT_STATUSES = ["unpaid", "part_paid", "paid", "credited"] as const;
export type SettlementStatus = (typeof SETTLEMENT_STATUSES)[number];

export interface SettlementInput {
  totalKobo: Kobo;
  /** Cash allocated to the invoice, net of reversals. */
  paidKobo: Kobo;
  /** WHT the client deducted, recorded on allocations, net of reversals. */
  whtRecordedKobo: Kobo;
  /** VAT the client withheld, recorded on allocations, net of reversals. */
  vatWithheldKobo: Kobo;
  /** Credit notes against the invoice (slice 6.7), as a positive figure. */
  creditedKobo: Kobo;
  /** What those credit notes released beyond what the invoice still owed (slice 6.7). */
  releasedKobo: Kobo;
  /** Expected WHT now: the invoice's, less its credit notes', plus WHT they kept. */
  expectedWhtKobo: Kobo;
  clientDeductsWht: "expected" | "not_deducted";
  dueDate: string | null;
}

export interface Settlement {
  outstandingKobo: Kobo;
  status: SettlementStatus;
  /** Outstanding and past its due date (on top of the status). */
  overdue: boolean;
  /** Recorded − expected WHT once the invoice is paid with WHT recorded; null otherwise. */
  whtVarianceKobo: Kobo | null;
  /** Paid with no WHT by a client marked as deducting it (decision 11). */
  paidWithoutWht: boolean;
}

export function settle(input: SettlementInput, today: string): Settlement {
  const outstanding =
    input.totalKobo -
    input.paidKobo -
    input.whtRecordedKobo -
    input.vatWithheldKobo -
    input.creditedKobo +
    input.releasedKobo;
  if (outstanding < 0n) {
    // The database's invariant (allocations + WHT + VAT withheld + credits ≤ total) makes this
    // impossible; a reader that sees it has inconsistent rows.
    throw new RangeError("An invoice can't be settled past its total");
  }
  const status: SettlementStatus =
    input.creditedKobo > 0n && input.creditedKobo >= input.totalKobo
      ? "credited"
      : outstanding === 0n
        ? "paid"
        : outstanding < input.totalKobo
          ? "part_paid"
          : "unpaid";
  const paid = status === "paid";
  return {
    outstandingKobo: outstanding,
    status,
    overdue: outstanding > 0n && input.dueDate !== null && today > input.dueDate,
    whtVarianceKobo:
      paid && input.whtRecordedKobo > 0n && input.whtRecordedKobo !== input.expectedWhtKobo
        ? input.whtRecordedKobo - input.expectedWhtKobo
        : null,
    paidWithoutWht:
      paid &&
      input.clientDeductsWht === "expected" &&
      input.expectedWhtKobo > 0n &&
      input.whtRecordedKobo === 0n &&
      input.paidKobo > 0n,
  };
}

/** The status chip's words. Overdue shows instead of Unpaid or Part paid. */
export function settlementLabel(s: Pick<Settlement, "status" | "overdue">): string {
  if (s.overdue) return "Overdue";
  switch (s.status) {
    case "paid":
      return "Paid";
    case "part_paid":
      return "Part paid";
    case "credited":
      return "Credited";
    case "unpaid":
      return "Unpaid";
  }
}

/** "WHT variance: ₦1,780.00 more than expected" / "… less than expected". */
export function whtVarianceText(varianceKobo: Kobo): string {
  const abs = varianceKobo < 0n ? -varianceKobo : varianceKobo;
  return `WHT variance: ${formatNaira(abs)} ${varianceKobo < 0n ? "less" : "more"} than expected`;
}
