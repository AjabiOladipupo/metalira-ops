import "server-only";

import { jobAmount } from "@/lib/billing/job-amount";
import type { PricingRateCard } from "@/lib/billing/pricing";
import { formatDate } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import { NO_FIXED_SITE_NAME } from "@/lib/no-fixed-site";
import {
  formatLineRate,
  normaliseKeyPart,
  rateCardInForce,
  STANDARD_BAND,
  type RateCardVersion,
} from "@/lib/rate-cards";
import type { recordJobSchema } from "@/server/business/invoicing/jobs";

import { loadContractDetail, loadJobsFor } from "./billing-card-data";
import type { CapabilityPreview, PreviewFn } from "./types";

/**
 * The one-row preview for logging a finished job (Lira decision 39, slice L2.13): the contract,
 * the site or "No fixed site", the day, the job rate, the quantity and the amount the invoice
 * will carry, priced by the same tested function the invoice drafts use (`jobAmount` over
 * `priceWork`). It also says how many jobs on that rate are already recorded that day, so the
 * person can spot a job logged twice. Reads as the person; changes nothing.
 */

/** A contract's versions as the pricing takes them (a line id per position; only grouping uses it). */
export function pricingCards(versions: readonly RateCardVersion[]): PricingRateCard[] {
  return versions.map((v) => ({
    id: v.id,
    effectiveFrom: v.effectiveFrom,
    effectiveTo: v.effectiveTo,
    lines: v.lines.map((line, i) => ({ ...line, id: `${v.id}:${i}` })),
  }));
}

function refuse(summary: string): CapabilityPreview {
  return { summary, changes: [] };
}

/** "Logo design", or "Logo design · Rush" for a band other than standard. */
export function jobRateLabel(role: string, band: string): string {
  const b = normaliseKeyPart(band);
  return b === "" || b === STANDARD_BAND ? role.trim() : `${role.trim()} · ${band.trim()}`;
}

export const previewRecordJob: PreviewFn<typeof recordJobSchema> = async (ctx) => {
  const { data } = ctx;
  const contract = await loadContractDetail(ctx, data.contractId);
  if (!contract) return refuse("That contract wasn't found.");
  if (contract.type !== "per_job") return refuse("Jobs are recorded on per job contracts only.");
  if (contract.status !== "active") {
    return refuse(`${contract.reference} isn't live, so jobs can't be recorded on it.`);
  }
  const site = data.siteId ? contract.sites.find((s) => s.id === data.siteId) : null;
  if (data.siteId && !site) return refuse("That site isn't on this contract.");
  const siteName = site?.name ?? NO_FIXED_SITE_NAME;
  const { role, band } = data.rateKey;
  const label = jobRateLabel(role, band);
  const version = rateCardInForce(contract.versions, data.workDate, contract.endDate);
  const priced = jobAmount(
    {
      workDate: data.workDate,
      role,
      band,
      quantity: data.quantity,
      siteId: data.siteId ?? "no-fixed-site",
      siteName,
    },
    pricingCards(contract.versions),
    { id: contract.id, endDate: contract.endDate },
  );
  if (!priced.ok || !version) {
    return refuse(
      priced.ok || priced.reason === "no_rate_line"
        ? `The rate card in force on ${formatDate(data.workDate)} has no job rate for ${label}. Add it to the rate card first.`
        : `${formatDate(data.workDate)} is after the contract's last day.`,
    );
  }
  const jobs = await loadJobsFor(ctx, contract.id);
  const already = jobs.filter(
    (j) =>
      j.status === "approved" &&
      j.workDate === data.workDate &&
      normaliseKeyPart(j.role) === normaliseKeyPart(role) &&
      (normaliseKeyPart(j.band) || STANDARD_BAND) === (normaliseKeyPart(band) || STANDARD_BAND),
  );
  const amount = formatNaira(priced.amountKobo);
  const rate = formatLineRate({ rateKobo: priced.unitRateKobo, unit: "job" });
  const changes: CapabilityPreview["changes"] = [
    { label: "Day", after: formatDate(data.workDate) },
    { label: "Site", after: siteName },
    { label: "Job rate", after: `${label} · ${rate}` },
    { label: "Quantity", after: String(data.quantity) },
    { label: "Description", after: data.description },
    { label: "Amount", after: `${amount} before VAT` },
  ];
  if (already.length > 0) {
    const n = already.reduce((sum, j) => sum + j.quantity, 0);
    changes.push({
      label: "Already recorded that day",
      after: `${n} ${label} ${n === 1 ? "job" : "jobs"}. Check this isn't the same job twice.`,
    });
  }
  changes.push({
    label: "Billing",
    after: "On the next draft invoice. Nothing is posted or sent.",
  });
  return {
    summary: `Logs ${data.quantity} ${label} ${data.quantity === 1 ? "job" : "jobs"} on ${formatDate(
      data.workDate,
    )} for ${amount} before VAT. Nothing is posted or sent.`,
    changes,
  };
};
