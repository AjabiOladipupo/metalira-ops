import { PAY_EDITORS, PAY_READERS } from "@/lib/pay-access";
import type { ManagerRole } from "@/lib/roles";

/**
 * Pay reviews (slice 5.3b). Isomorphic. Who sees them is who sees pay; owner, super admin and HR
 * propose; owner, super admin and Finance approve, never the proposer. The database repeats every rule.
 */
export const PAY_REVIEW_READERS = PAY_READERS;
export const PAY_REVIEW_PROPOSERS = PAY_EDITORS;
export const PAY_REVIEW_APPROVERS = [
  "owner",
  "super_admin",
  "finance",
] as const satisfies readonly ManagerRole[];

export type PayReviewState =
  | "raise"
  | "own"
  | "no_pay"
  | "left"
  | "later"
  | "grade"
  | "retired_allowance"
  | "not_monthly"
  | "not_paid_here";

/** Why somebody chosen is not raised. */
export const PAY_REVIEW_LEFT_OUT: Record<Exclude<PayReviewState, "raise">, string> = {
  own: "Your own pay. Someone else must propose it.",
  no_pay: "No pay rate yet. Add one on their Pay tab.",
  left: "Left before the start date.",
  later: "Already has pay from that date or later.",
  grade: "On a pay grade. Change the grade's amounts instead.",
  retired_allowance: "Has a retired allowance. Change their pay on their Pay tab.",
  not_monthly: "Paid by the day or hour. An amount is added to monthly pay only.",
  not_paid_here: "Not paid through Metalira for the start date. Left as it is.",
};

export const PAY_REVIEW_STATUS = {
  pending: "Waiting for approval",
  approved: "Approved",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
} as const;
export type PayReviewStatus = keyof typeof PAY_REVIEW_STATUS;

/** "8" or "8.33" percent as basis points; null when it isn't a percent from 0.01 to 100. */
export function percentToBps(input: string): number | null {
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(input.trim().replace(/\s*%$/, ""));
  if (!match) return null;
  const bps = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return bps >= 1 && bps <= 10000 ? bps : null;
}

export function percentWords(bps: number): string {
  const rest = bps % 100;
  return `${Math.floor(bps / 100)}${rest ? `.${String(rest).padStart(2, "0").replace(/0$/, "")}` : ""}%`;
}
