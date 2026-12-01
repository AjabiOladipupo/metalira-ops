/**
 * The October 2026 golden clients as Work Units and rate cards (slice 6.0), for the engine tests.
 * fixtures/october-2026-golden.json holds only the invoice figures (INV-0412 to INV-0414); the work
 * behind them follows docs/PHASE_6.md "Worked check":
 * - Coastline (manned_post, Apapa Warehouse 3): Guard · Day 22 shifts × ₦12,500, Guard · Night
 *   20 shifts × ₦15,000, night overtime 12 h × ₦1,875 an hour; WHT 2% on every line.
 * - Marina (manned_post, hourly cleaning at Marina Towers): Cleaner 38 shifts of 10 h = 22,800 min
 *   × ₦1,100 an hour = ₦418,000.
 * - Greenfield (fixed_monthly, live since 1 Sep): Facility services ₦396,000 a month, October in
 *   full.
 */
import { parseNairaToKobo, type Kobo } from "@/lib/money";
import type { PricingRateCard, PricingWorkUnit } from "@/lib/billing/pricing";

export const kobo = (naira: string | number): Kobo => parseNairaToKobo(String(naira));

export const OCTOBER = { from: "2026-10-01", to: "2026-10-31" } as const;

function octDate(day: number): string {
  return `2026-10-${String(day).padStart(2, "0")}`;
}

export const coastlineCard: PricingRateCard = {
  id: "rc-coastline-1",
  effectiveFrom: "2026-01-01",
  effectiveTo: null,
  lines: [
    {
      id: "rl-guard-day",
      role: "Guard",
      band: "Day",
      unit: "shift",
      rateKobo: kobo(12500),
      currency: "NGN",
      otRateKobo: null,
      otMultiplierBps: null,
      serviceType: "services",
      whtRateBps: 200,
    },
    {
      id: "rl-guard-night",
      role: "Guard",
      band: "Night",
      unit: "shift",
      rateKobo: kobo(15000),
      currency: "NGN",
      otRateKobo: kobo(1875),
      otMultiplierBps: 15000,
      serviceType: "services",
      whtRateBps: 200,
    },
  ],
};

export function coastlineUnits(): PricingWorkUnit[] {
  const units: PricingWorkUnit[] = [];
  for (let i = 1; i <= 22; i++) {
    units.push({
      id: `wu-c-day-${i}`,
      siteId: "site-apapa",
      siteName: "Apapa Warehouse 3",
      workDate: octDate(i),
      // Written as the post has it: the key ignores case and spacing.
      role: i % 2 === 0 ? "guard" : "Guard",
      band: i % 3 === 0 ? " day " : "Day",
      unit: "shift",
      quantityMinutes: 720,
      otMinutes: 0,
    });
  }
  for (let i = 1; i <= 20; i++) {
    units.push({
      id: `wu-c-night-${i}`,
      siteId: "site-apapa",
      siteName: "Apapa Warehouse 3",
      workDate: octDate(i + 5),
      role: "Guard",
      band: "Night",
      unit: "shift",
      quantityMinutes: 720,
      // 12 of the nights ran an hour over: 12 h of overtime.
      otMinutes: i <= 12 ? 60 : 0,
    });
  }
  return units;
}

export const marinaCard: PricingRateCard = {
  id: "rc-marina-1",
  effectiveFrom: "2026-06-01",
  effectiveTo: null,
  lines: [
    {
      id: "rl-cleaner-hour",
      role: "Cleaner",
      band: "standard",
      unit: "hour",
      rateKobo: kobo(1100),
      currency: "NGN",
      otRateKobo: null,
      otMultiplierBps: null,
      serviceType: "services",
      whtRateBps: 200,
    },
  ],
};

export function marinaUnits(): PricingWorkUnit[] {
  return Array.from({ length: 38 }, (_, i) => ({
    id: `wu-m-${i + 1}`,
    siteId: "site-marina",
    siteName: "Marina Towers",
    workDate: octDate((i % 31) + 1),
    role: "Cleaner",
    band: "standard",
    unit: "hour" as const,
    quantityMinutes: 600,
    otMinutes: 0,
  }));
}

export const greenfieldCard: PricingRateCard = {
  id: "rc-greenfield-1",
  effectiveFrom: "2026-09-01",
  effectiveTo: null,
  lines: [
    {
      id: "rl-fm-month",
      role: "Facility services",
      band: "standard",
      unit: "month",
      rateKobo: kobo(396000),
      currency: "NGN",
      otRateKobo: null,
      otMultiplierBps: null,
      serviceType: "services",
      whtRateBps: 200,
    },
  ],
};
