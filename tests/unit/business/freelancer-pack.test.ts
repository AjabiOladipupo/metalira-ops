/**
 * Freelancer pack FP.1 and FP.2 (docs/FREELANCER_PACK.md), the pure parts:
 * - FP.1: the consultancy or professional services type starts at 5% WHT (the owner, 2 Dec 2026,
 *   as the WHT Regulations 2024 and the accountant say), editable per line; services companies are
 *   offered it and their new lines start on it; workforce companies see the list they had.
 * - FP.2: an invoice line for a job on the hidden "No fixed site" names no site, a real site's
 *   line still does, and the amounts are the same either way; the unbilled queue's site names
 *   leave it out; a services company's contract activates with no visible site and no geofence,
 *   while any other company still needs one (MLCT3).
 */
import { describe, expect, it } from "vitest";

import { planActivation, type ActivationInput } from "@/lib/activation";
import {
  priceWorkUnits,
  type PricingRateCard,
  type PricingRateLine,
  type PricingWorkUnit,
} from "@/lib/billing/pricing";
import { NO_FIXED_SITE_NAME, siteSuffix, visibleSiteNames } from "@/lib/no-fixed-site";
import {
  DEFAULT_WHT_BPS,
  SERVICE_TYPES,
  defaultServiceType,
  parseRateLine,
  serviceTypesFor,
  type RateLineInput,
} from "@/lib/rate-cards";

const input = (over: Partial<RateLineInput> = {}): RateLineInput => ({
  role: "Strategy session",
  band: "",
  unit: "job",
  rate: "250,000",
  otRate: "",
  otMultiplier: "",
  serviceType: "consultancy",
  whtRate: "",
  ...over,
});

describe("FP.1 consultancy WHT default", () => {
  it("starts consultancy at 5% and leaves every other default as it was", () => {
    expect(DEFAULT_WHT_BPS.consultancy).toBe(500);
    expect(DEFAULT_WHT_BPS.services).toBe(200);
    expect(DEFAULT_WHT_BPS.management_fee).toBe(500);
    expect(DEFAULT_WHT_BPS.goods).toBe(200);
    expect(DEFAULT_WHT_BPS.reimbursed_cost).toBe(0);
  });

  it("gives a blank WHT on a consultancy line 5%, and keeps a rate the person types", () => {
    const blank = parseRateLine(input());
    expect(blank.ok && blank.line.whtRateBps).toBe(500);
    expect(blank.ok && blank.line.serviceType).toBe("consultancy");
    const typed = parseRateLine(input({ whtRate: "2" }));
    expect(typed.ok && typed.line.whtRateBps).toBe(200);
  });

  it("offers consultancy to services companies and starts their new lines there", () => {
    expect(serviceTypesFor("services")).toEqual([...SERVICE_TYPES]);
    expect(defaultServiceType("services")).toBe("consultancy");
  });

  it("changes nothing for workforce companies, except keeping a line's existing type", () => {
    expect(serviceTypesFor("workforce")).not.toContain("consultancy");
    expect(serviceTypesFor("workforce")).toEqual(SERVICE_TYPES.filter((t) => t !== "consultancy"));
    expect(serviceTypesFor("workforce", "consultancy")).toContain("consultancy");
    expect(defaultServiceType("workforce")).toBe("services");
  });
});

const consultLine: PricingRateLine = {
  id: "j",
  role: "Strategy session",
  band: "standard",
  unit: "job",
  rateKobo: 25_000_000n,
  currency: "NGN",
  otRateKobo: null,
  otMultiplierBps: null,
  serviceType: "consultancy",
  whtRateBps: 500,
};

const cards: PricingRateCard[] = [
  { id: "v1", effectiveFrom: "2026-11-01", effectiveTo: null, lines: [consultLine] },
];

function job(id: string, siteId: string, siteName: string, quantity: number): PricingWorkUnit {
  return {
    id,
    siteId,
    siteName,
    workDate: "2026-11-20",
    role: "Strategy session",
    band: "standard",
    unit: "job",
    quantityMinutes: 0,
    otMinutes: 0,
    quantity,
  };
}

describe("FP.2 jobs with no fixed site", () => {
  it("names no site on the placeholder's invoice line and prices it the same", () => {
    const [line] = priceWorkUnits([job("u1", "ph", NO_FIXED_SITE_NAME, 2)], cards, {
      id: "ctr",
      endDate: null,
    });
    expect(line?.description).toBe("Strategy session jobs, 20 Nov 2026");
    expect(line?.amountKobo).toBe(50_000_000n);
    // WHT at 5% on the amount before VAT: ₦25,000 on ₦500,000.
    expect(line?.expectedWhtKobo).toBe(2_500_000n);
    expect(line?.serviceType).toBe("consultancy");
  });

  it("still names a real site, and keeps the two apart as separate lines", () => {
    const lines = priceWorkUnits(
      [job("u1", "ph", NO_FIXED_SITE_NAME, 1), job("u2", "s1", "Yaba Tech Hub", 1)],
      cards,
      { id: "ctr", endDate: null },
    );
    expect(lines.map((l) => l.description).sort()).toEqual([
      "Strategy session jobs, 20 Nov 2026",
      "Strategy session jobs, 20 Nov 2026 · Yaba Tech Hub",
    ]);
    expect(lines.reduce((sum, l) => sum + l.amountKobo, 0n)).toBe(50_000_000n);
  });

  it("leaves the placeholder out of site names", () => {
    expect(siteSuffix(NO_FIXED_SITE_NAME)).toBe("");
    expect(siteSuffix("Yaba Tech Hub")).toBe(" · Yaba Tech Hub");
    expect(visibleSiteNames([{ name: NO_FIXED_SITE_NAME }, { name: "Yaba Tech Hub" }])).toEqual([
      "Yaba Tech Hub",
    ]);
  });

  const activation = (over: Partial<ActivationInput>): ActivationInput => ({
    contract: { status: "draft", type: "per_job", startDate: "2026-12-01", endDate: null },
    today: "2026-12-01",
    clientArchived: false,
    hasBillingContact: true,
    sites: [],
    versions: [
      {
        id: "v1",
        effectiveFrom: "2026-12-01",
        effectiveTo: null,
        note: null,
        lines: [consultLine],
      },
    ],
    headcount: [],
    ...over,
  });

  it("activates a services company's contract with no visible site", () => {
    const plan = planActivation(activation({ noFixedSite: true }));
    expect(plan.ready).toBe(true);
    expect(plan.issues).toEqual([]);
  });

  it("still asks any other company for a site (MLCT3)", () => {
    const plan = planActivation(activation({}));
    expect(plan.ready).toBe(false);
    expect(plan.issues.map((i) => i.code)).toContain("MLCT3");
  });
});
