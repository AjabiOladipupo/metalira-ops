/**
 * Slice 8.5: phase reviews and milestones (docs/PHASE_8.md "What 8.5 built"). Pure: shared by
 * the server, the project page and the tests.
 */

import { applyBps, type Kobo } from "@/lib/money";
import { DEFAULT_WHT_BPS, type ServiceType } from "@/lib/rate-cards";

/** The largest milestone: ₦10,000,000,000 (as a budget line, 8.4). */
export const MAX_MILESTONE_KOBO = 1_000_000_000_000n;

/**
 * What a milestone may pay for: the service types invoices use, never a reimbursed cost (that is
 * a cost passed on, 7.4). Consultancy only for a services company (as rate lines, FP.1; the
 * database checks it, MLMSG).
 */
export const MILESTONE_SERVICE_TYPES = [
  "services",
  "management_fee",
  "rent_hire",
  "goods",
  "other",
  "recruitment_fee",
  "consultancy",
] as const satisfies readonly ServiceType[];

export type MilestoneServiceType = (typeof MILESTONE_SERVICE_TYPES)[number];

/** The service types a company is offered for a milestone. */
export function milestoneServiceTypesFor(servicesCompany: boolean): MilestoneServiceType[] {
  return MILESTONE_SERVICE_TYPES.filter((t) => servicesCompany || t !== "consultancy");
}

/** A milestone's first service type: consultancy for a services company, else services. */
export function defaultMilestoneServiceType(servicesCompany: boolean): MilestoneServiceType {
  return servicesCompany ? "consultancy" : "services";
}

/** The WHT rate a milestone takes when the person leaves it empty. */
export function defaultMilestoneWhtBps(serviceType: MilestoneServiceType): number {
  return DEFAULT_WHT_BPS[serviceType];
}

/** The WHT the client is expected to deduct from a milestone line: on the amount before VAT. */
export function milestoneExpectedWht(amountKobo: Kobo, whtRateBps: number): Kobo {
  return applyBps(amountKobo, whtRateBps);
}

export type ReviewDecision = "approved" | "returned" | "withdrawn";

export const REVIEW_DECISION_LABELS: Record<ReviewDecision, string> = {
  approved: "Signed off",
  returned: "Returned",
  withdrawn: "Withdrawn",
};

/** Where a phase stands for sign-off: no review yet, one waiting, or signed off. */
export type PhaseReviewState = "open" | "waiting" | "approved";

/** A phase's sign-off state from its reviews' decisions (null: waiting). */
export function phaseReviewState(
  reviews: readonly { decision: ReviewDecision | null }[],
): PhaseReviewState {
  if (reviews.some((r) => r.decision === "approved")) return "approved";
  if (reviews.some((r) => r.decision === null)) return "waiting";
  return "open";
}

/**
 * Whether a phase's milestone can be set, changed or removed: only while no review waits and
 * none was approved (the database's MLMS6), and only on a project that bills (MLMS3).
 */
export function milestoneEditable(bills: boolean, state: PhaseReviewState): boolean {
  return bills && state === "open";
}

/** Who may decide a waiting review: not the person who asked for it (two people, MLMS9). */
export function canDecideReview(review: {
  decision: ReviewDecision | null;
  requestedByYou: boolean;
  youDecide: boolean;
}): boolean {
  return review.decision === null && !review.requestedByYou && review.youDecide;
}

/** A link is shown again only while it can still be used. */
export function linkUsable(
  link: { expiresAt: string } | null,
  nowMs: number,
): link is { expiresAt: string } {
  return link !== null && Date.parse(link.expiresAt) > nowMs;
}

/** At most 5 client links a review (MLMSD). */
export const MAX_REVIEW_LINKS = 5;
