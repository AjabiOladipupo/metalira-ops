/**
 * Rebillable costs on invoices (slice 7.4; docs/PHASE_7.md "What 7.4 built"). Pure: no database,
 * no clock.
 *
 * What waits is read from the database (public.rebillable_cost_inputs, which decides which
 * contract each cost waits on, its date, description, service type and WHT rate); this module
 * prices it and puts it in the billing period that holds its date:
 *
 * - a cost line's amount is the cost plus the cost × the contract's markup in force on the
 *   invoice's issue date, rounded half up once per line (rule 1; the twin of the database's
 *   `cost + billing_div_half_up(cost × markup, 10000)` in write_invoice_draft_lines);
 * - the markup in force on a day is the version with the latest `effectiveFrom` on or before it,
 *   the latest written first (`seq`); no version is 0% (owner question 4);
 * - a cost is billed in the period holding its `billDate` (its date inside the contract's
 *   go-live and end dates), as its own line, VAT-able, with its WHT on the amount before VAT.
 */

import { formatDate } from "@/lib/dates";
import { applyBps, formatNaira, type Kobo } from "@/lib/money";
import { formatPercentBps, type ServiceType } from "@/lib/rate-cards";

import type { BillingPeriod } from "./periods";
import type { PricedLine } from "./pricing";

/** Why a rebillable cost waits for a contract (it is never billed until it has one). */
export type RebillWaitingReason =
  "contract_not_live" | "no_contract" | "several_contracts" | "worker";

export const REBILL_WAITING_LABELS: Record<RebillWaitingReason, string> = {
  contract_not_live: "Its contract isn't live yet",
  no_contract: "No live contract covers its site or client on its date",
  several_contracts: "More than one live contract covers its site or client on its date",
  worker: "Tagged to a person: tag it to a site, contract or client to bill it",
};

/** A rebillable cost entry's month, or a materials issue, as the database lists it. */
export interface RebillableCost {
  sourceKind: "cost_entry" | "stock_movement";
  costEntryId: string | null;
  stockMovementId: string | null;
  /** A cost entry's month (the 1st); null for a materials issue. */
  costMonth: string | null;
  /** The cost's date (an entry's date, a later month's 1st, or the issue's date). */
  itemDate: string;
  /** The date that decides its billing period; null while it waits for a contract. */
  billDate: string | null;
  contractId: string | null;
  siteId: string | null;
  costKobo: Kobo;
  /** As the invoice prints it: "Materials: Bleach 10 L", or the cost's description. */
  description: string;
  serviceType: ServiceType;
  whtRateBps: number;
  waitingReason: RebillWaitingReason | null;
}

/** One version of a contract's rebill terms. */
export interface RebillTermsVersion {
  contractId: string;
  effectiveFrom: string;
  markupBps: number;
  rebillMaterials: boolean;
  /** Order written: on the same date, the higher wins. */
  seq: number;
}

/** The largest markup: cost plus 100%. */
export const MAX_MARKUP_BPS = 10_000;

/** The contract's markup in force on `on` (no version: 0%). */
export function markupInForce(
  versions: readonly RebillTermsVersion[],
  contractId: string,
  on: string,
): number {
  let best: RebillTermsVersion | null = null;
  for (const v of versions) {
    if (v.contractId !== contractId || v.effectiveFrom > on) continue;
    if (
      best === null ||
      v.effectiveFrom > best.effectiveFrom ||
      (v.effectiveFrom === best.effectiveFrom && v.seq > best.seq)
    ) {
      best = v;
    }
  }
  return best?.markupBps ?? 0;
}

/** Cost plus markup, rounded half up once. */
export function rebillAmount(costKobo: Kobo, markupBps: number): Kobo {
  if (costKobo <= 0n) throw new RangeError("rebillAmount: the cost must be above zero");
  if (!Number.isInteger(markupBps) || markupBps < 0 || markupBps > MAX_MARKUP_BPS) {
    throw new RangeError("rebillAmount: the markup must be 0 to 10,000 basis points");
  }
  return costKobo + applyBps(costKobo, markupBps);
}

/** A stable key for one cost (an entry's month, or a movement). */
export function rebillKey(
  cost: Pick<RebillableCost, "sourceKind" | "costEntryId" | "stockMovementId" | "costMonth">,
): string {
  return cost.sourceKind === "cost_entry"
    ? `cost_entry:${cost.costEntryId}:${cost.costMonth}`
    : `stock_movement:${cost.stockMovementId}`;
}

/** The costs waiting on `contractId` whose bill date falls in `period`, in date order. */
export function costsInPeriod(
  costs: readonly RebillableCost[],
  contractId: string,
  period: BillingPeriod,
): RebillableCost[] {
  return costs
    .filter(
      (c) =>
        c.contractId === contractId &&
        c.billDate !== null &&
        c.billDate >= period.from &&
        c.billDate <= period.to,
    )
    .sort((a, b) =>
      a.itemDate !== b.itemDate
        ? a.itemDate < b.itemDate
          ? -1
          : 1
        : rebillKey(a) < rebillKey(b)
          ? -1
          : rebillKey(a) > rebillKey(b)
            ? 1
            : 0,
    );
}

/** One cost as its own invoice line, at cost plus `markupBps`. */
export function costLine(cost: RebillableCost, markupBps: number): PricedLine {
  const amount = rebillAmount(cost.costKobo, markupBps);
  const what = cost.sourceKind === "stock_movement" ? "Issued" : "Cost of";
  const priced =
    markupBps === 0 ? "at cost" : `${formatNaira(cost.costKobo)} + ${formatPercentBps(markupBps)}`;
  return {
    description: cost.description,
    sourceSummary: `${what} ${formatDate(cost.itemDate)}, ${priced}`,
    rateLineId: null,
    rateCardId: null,
    unit: "cost",
    quantity: "1",
    unitRateKobo: amount,
    amountKobo: amount,
    vatable: true,
    serviceType: cost.serviceType,
    whtRateBps: cost.whtRateBps,
    expectedWhtKobo: applyBps(amount, cost.whtRateBps),
    sources: [
      {
        kind: "cost",
        sourceKind: cost.sourceKind,
        costEntryId: cost.costEntryId,
        stockMovementId: cost.stockMovementId,
        costMonth: cost.costMonth,
        siteId: cost.siteId,
        itemDate: cost.itemDate,
        costKobo: cost.costKobo,
        markupBps,
      },
    ],
  };
}

/** The cost lines of one contract's period, priced at the markup in force on `on`. */
export function costLinesFor(
  costs: readonly RebillableCost[],
  versions: readonly RebillTermsVersion[],
  contractId: string,
  period: BillingPeriod,
  on: string,
): PricedLine[] {
  const markup = markupInForce(versions, contractId, on);
  return costsInPeriod(costs, contractId, period).map((c) => costLine(c, markup));
}

/** "15", "12.5" or "12.5%" as basis points (1500, 1250); null outside 0% to 100% or unreadable. */
export function parseMarkupPercent(text: string): number | null {
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?\s*%?$/.exec(text.trim());
  if (!match) return null;
  const bps = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return bps <= MAX_MARKUP_BPS ? bps : null;
}
