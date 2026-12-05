/**
 * What one recorded job will bill (Lira decision 39, slice L2.13): the job card's amount, worked
 * out by the very pricing the invoice drafts use (`priceWork`), so the card and the posted line
 * can never differ. Pure: no database, no clock.
 */

import type { Kobo } from "@/lib/money";

import { priceWork, type PricedLine, type PricingRateCard } from "./pricing";

export interface JobToPrice {
  workDate: string;
  role: string;
  band: string;
  quantity: number;
  siteId: string;
  siteName: string;
}

export type JobAmount =
  | { ok: true; line: PricedLine; amountKobo: Kobo; unitRateKobo: Kobo }
  | { ok: false; reason: "no_rate_line" | "after_contract_end" };

/** The one invoice line this job makes on its own, priced from the rate card in force that day. */
export function jobAmount(
  job: JobToPrice,
  rateCards: readonly PricingRateCard[],
  contract: { id: string; endDate: string | null },
): JobAmount {
  const priced = priceWork(
    [
      {
        id: "job",
        siteId: job.siteId,
        siteName: job.siteName,
        workDate: job.workDate,
        role: job.role,
        band: job.band,
        unit: "job",
        quantityMinutes: 0,
        otMinutes: 0,
        quantity: job.quantity,
      },
    ],
    rateCards,
    contract,
  );
  const held = priced.heldOut[0];
  if (held) {
    return {
      ok: false,
      reason: held.reason === "after_contract_end" ? "after_contract_end" : "no_rate_line",
    };
  }
  const line = priced.lines[0];
  if (!line) return { ok: false, reason: "no_rate_line" };
  return { ok: true, line, amountKobo: line.amountKobo, unitRateKobo: line.unitRateKobo };
}
