/**
 * Project milestones on invoices (slice 8.5; docs/PHASE_8.md "What 8.5 built"). Pure: no
 * database, no clock.
 *
 * What waits is read from the database (public.billable_milestone_inputs: each approved phase
 * review whose milestone no standing invoice line bills, with the contract it bills, its bill
 * date, description, service type, WHT rate and site). This module puts it in the billing period
 * that holds its bill date, as its own line:
 *
 * - the line's amount is the milestone's amount, as a person entered it (never worked out, never
 *   set by Lira), quantity 1, VAT-able at the invoice's treatment (the contract's VAT rules, as
 *   every other line);
 * - its WHT is the milestone's rate on the amount before VAT, half up once (the database's
 *   `billing_div_half_up(amount × bps, 10000)`);
 * - the bill date is the approval day in the company's time zone, inside the contract's go-live
 *   and end dates; a milestone whose contract isn't live waits (contract_not_live).
 */

import { formatDate } from "@/lib/dates";
import { applyBps, type Kobo } from "@/lib/money";
import type { ServiceType } from "@/lib/rate-cards";

import type { BillingPeriod } from "./periods";
import type { PricedLine } from "./pricing";

/** Why an approved milestone can't be billed yet. */
export type MilestoneWaitingReason = "contract_not_live";

export const MILESTONE_WAITING_LABELS: Record<MilestoneWaitingReason, string> = {
  contract_not_live: "Its contract isn't live yet",
};

/** One approved phase review's milestone, as the database lists it. */
export interface BillableMilestone {
  reviewId: string;
  milestoneId: string;
  projectId: string;
  phaseId: string;
  /** The company's day the review was approved. */
  approvedOn: string;
  /** Who approved it: a member on the project page, or the client through the accept link. */
  route: "manager" | "client_link";
  /** The date that decides its billing period; null while its contract isn't live. */
  billDate: string | null;
  contractId: string;
  /** The project's site when it is on the contract, else null. */
  siteId: string | null;
  amountKobo: Kobo;
  /** As the invoice prints it: "Milestone: Phase 1, Lekki fit-out". */
  description: string;
  serviceType: ServiceType;
  whtRateBps: number;
  waitingReason: MilestoneWaitingReason | null;
  /** For a client's acceptance, who made the link it used (review L2); else null. */
  linkMadeByName?: string | null;
  /**
   * Slice 8.7 (review L1): it was billed and its line credited in full, so it waits again. An
   * owner, a super admin or Finance may keep it off invoices instead ("Don't bill again").
   */
  returned?: boolean;
}

/** A stable key for one milestone (its approved review). */
export function milestoneKey(m: Pick<BillableMilestone, "reviewId">): string {
  return `project_milestone:${m.reviewId}`;
}

/** The milestones waiting on `contractId` whose bill date falls in `period`, in date order. */
export function milestonesInPeriod(
  milestones: readonly BillableMilestone[],
  contractId: string,
  period: BillingPeriod,
): BillableMilestone[] {
  return milestones
    .filter(
      (m) =>
        m.contractId === contractId &&
        m.waitingReason === null &&
        m.billDate !== null &&
        m.billDate >= period.from &&
        m.billDate <= period.to,
    )
    .sort((a, b) =>
      a.approvedOn !== b.approvedOn
        ? a.approvedOn < b.approvedOn
          ? -1
          : 1
        : a.reviewId < b.reviewId
          ? -1
          : a.reviewId > b.reviewId
            ? 1
            : 0,
    );
}

/** One milestone as its own invoice line, at its amount. */
export function milestoneLine(m: BillableMilestone): PricedLine {
  if (m.amountKobo <= 0n) throw new RangeError("milestoneLine: the amount must be above zero");
  if (!Number.isInteger(m.whtRateBps) || m.whtRateBps < 0 || m.whtRateBps > 2000) {
    throw new RangeError("milestoneLine: the WHT rate must be 0 to 2,000 basis points");
  }
  const by =
    m.route !== "client_link"
      ? "approved"
      : m.linkMadeByName
        ? `accepted by the client through a link made by ${m.linkMadeByName},`
        : "accepted by the client";
  return {
    description: m.description,
    sourceSummary: `Phase signed off, ${by} ${formatDate(m.approvedOn)}`,
    rateLineId: null,
    rateCardId: null,
    unit: "milestone",
    quantity: "1",
    unitRateKobo: m.amountKobo,
    amountKobo: m.amountKobo,
    vatable: true,
    serviceType: m.serviceType,
    whtRateBps: m.whtRateBps,
    expectedWhtKobo: applyBps(m.amountKobo, m.whtRateBps),
    sources: [
      {
        kind: "milestone",
        phaseReviewId: m.reviewId,
        siteId: m.siteId,
        approvedOn: m.approvedOn,
        amountKobo: m.amountKobo,
      },
    ],
  };
}

/** The milestone lines of one contract's period. */
export function milestoneLinesFor(
  milestones: readonly BillableMilestone[],
  contractId: string,
  period: BillingPeriod,
): PricedLine[] {
  return milestonesInPeriod(milestones, contractId, period).map(milestoneLine);
}
