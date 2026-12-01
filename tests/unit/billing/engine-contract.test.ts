/**
 * The temporary billing-engine adapter (src/lib/billing/engine-contract.ts) that slice 6.1 prices
 * with until slice 6.0 merges. These checks pin the behaviour the unbilled queue relies on; 6.0's
 * engine must pass them too when the queue switches to it (periods, proration that sums to the
 * monthly rate, overtime without a rate, VAT once, WHT per line).
 */
import { describe, expect, it } from "vitest";

import {
  billingPeriods,
  invoiceTotals,
  monthSlice,
  priceFixedPeriod,
  priceWorkUnits,
  prorateMonth,
  type EngineRateCard,
  type PricedLine,
} from "@/lib/billing/engine-contract";

describe("engine adapter (stands in for 6.0 until it merges)", () => {
  it("gives monthly, weekly, fortnightly and on-completion periods, clamped to go-live and end", () => {
    const base = { goLiveDate: "2026-10-14", endDate: null };
    expect(billingPeriods({ ...base, billingFrequency: "monthly" }, "2026-11-30")).toEqual([
      { from: "2026-10-14", to: "2026-10-31" },
      { from: "2026-11-01", to: "2026-11-30" },
    ]);
    // 14 Oct 2026 is a Wednesday; weeks run Monday to Sunday.
    expect(billingPeriods({ ...base, billingFrequency: "weekly" }, "2026-10-27")).toEqual([
      { from: "2026-10-14", to: "2026-10-18" },
      { from: "2026-10-19", to: "2026-10-25" },
    ]);
    expect(billingPeriods({ ...base, billingFrequency: "fortnightly" }, "2026-11-10")).toEqual([
      { from: "2026-10-14", to: "2026-10-27" },
      { from: "2026-10-28", to: "2026-11-10" },
    ]);
    expect(billingPeriods({ ...base, billingFrequency: "on_completion" }, "2026-11-10")).toEqual([
      { from: "2026-10-14", to: "2026-11-10" },
    ]);
    expect(
      billingPeriods(
        { goLiveDate: "2026-10-14", endDate: "2026-11-20", billingFrequency: "monthly" },
        "2026-11-25",
      ),
    ).toEqual([
      { from: "2026-10-14", to: "2026-10-31" },
      { from: "2026-11-01", to: "2026-11-20" },
    ]);
  });

  it("prorates a fixed month by calendar days and splits at a rate change", () => {
    expect(prorateMonth(30_000_000n, 18, 31)).toBe(17_419_355n);
    expect(prorateMonth(30_000_000n, 31, 31)).toBe(30_000_000n);
    const cards: EngineRateCard[] = [
      {
        id: "a",
        effectiveFrom: "2026-10-14",
        effectiveTo: "2026-10-19",
        lines: [
          {
            id: "la",
            role: "Facility management",
            band: "standard",
            unit: "month",
            rateKobo: 31_000_000n,
            otRateKobo: null,
            serviceType: "services",
            whtRateBps: 200,
          },
        ],
      },
      {
        id: "b",
        effectiveFrom: "2026-10-20",
        effectiveTo: null,
        lines: [
          {
            id: "lb",
            role: "Facility management",
            band: "standard",
            unit: "month",
            rateKobo: 62_000_000n,
            otRateKobo: null,
            serviceType: "services",
            whtRateBps: 200,
          },
        ],
      },
    ];
    const priced = priceFixedPeriod(
      { id: "c", goLiveDate: "2026-10-14", endDate: null },
      cards,
      { from: "2026-10-14", to: "2026-10-31" },
      "Head site",
    );
    // 6 days at ₦310,000 a month and 12 days at ₦620,000, of 31.
    expect(priced.lines.map((l) => l.amountKobo)).toEqual([6_000_000n, 24_000_000n]);
    expect(priced.gaps).toEqual([]);
  });

  it("bills no overtime without an overtime rate, and flags it", () => {
    const card: EngineRateCard = {
      id: "card",
      effectiveFrom: "2026-01-01",
      effectiveTo: null,
      lines: [
        {
          id: "line",
          role: "Guard",
          band: "standard",
          unit: "shift",
          rateKobo: 1_000_000n,
          otRateKobo: null,
          serviceType: "services",
          whtRateBps: 200,
        },
      ],
    };
    const result = priceWorkUnits(
      [
        {
          id: "u1",
          siteId: "s",
          kind: "shift_post",
          workDate: "2026-10-02",
          unit: "shift",
          quantityMinutes: 480,
          otMinutes: 90,
          quantity: null,
          role: "Guard",
          band: "standard",
        },
      ],
      [card],
      { endDate: null },
      { from: "2026-10-01", to: "2026-10-31" },
      () => "Site",
    );
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]!.amountKobo).toBe(1_000_000n);
    expect(result.heldOut).toEqual([{ workUnitId: "u1", reason: "no_ot_rate" }]);
  });

  it("rounds VAT once per invoice and WHT once per line", () => {
    const line = (amount: bigint, bps: number): PricedLine => ({
      description: "x",
      sourceSummary: "x",
      rateLineId: null,
      rateCardId: null,
      unit: "shift",
      quantity: "1",
      unitRateKobo: amount,
      amountKobo: amount,
      vatable: true,
      serviceType: "services",
      whtRateBps: bps,
      expectedWhtKobo: (amount * BigInt(bps) + 5_000n) / 10_000n,
      sources: [],
    });
    // ₦900,000 at 2% and ₦100,000 at 5% = ₦23,000 WHT (the facility-management split).
    const totals = invoiceTotals(
      [line(90_000_000n, 200), line(10_000_000n, 500)],
      { applies: true, rateBps: 750 },
      { deductsWht: "expected", withholdsVat: true },
    );
    expect(totals.expectedWhtKobo).toBe(2_300_000n);
    expect(totals.vatKobo).toBe(7_500_000n);
    expect(totals.expectedReceipts.map((r) => r.pattern)).toEqual([
      "full",
      "less_wht",
      "less_wht_and_vat",
    ]);
    const none = invoiceTotals(
      [line(90_000_000n, 200)],
      { applies: true, rateBps: 750 },
      { deductsWht: "not_deducted", withholdsVat: false },
    );
    expect(none.expectedWhtKobo).toBe(0n);
    expect(none.expectedReceipts).toHaveLength(1);
  });
});

describe("fixed-monthly splits add up to the monthly rate", () => {
  it("bills weekly slices of a 31-day month at exactly the monthly rate", () => {
    const rate = 30_000_000n;
    // Weeks of 4, 7, 7, 7 and 6 days.
    const slices = [
      [1, 4],
      [5, 11],
      [12, 18],
      [19, 25],
      [26, 31],
    ].map(([a, b]) => monthSlice(rate, a!, b!, 31));
    expect(slices.reduce((s, x) => s + x, 0n)).toBe(rate);
    const card: EngineRateCard = {
      id: "c",
      effectiveFrom: "2026-01-01",
      effectiveTo: null,
      lines: [
        {
          id: "l",
          role: "Facility management",
          band: "standard",
          unit: "month",
          rateKobo: rate,
          otRateKobo: null,
          serviceType: "services",
          whtRateBps: 200,
        },
      ],
    };
    const weeks = billingPeriods(
      { billingFrequency: "weekly", goLiveDate: "2026-10-01", endDate: null },
      "2026-11-01",
    ).filter((w) => w.from <= "2026-10-31");
    const total = weeks
      .flatMap(
        (w) =>
          priceFixedPeriod({ id: "k", goLiveDate: "2026-10-01", endDate: null }, [card], w, "Site")
            .lines,
      )
      .filter((l) => l.sources.every((s) => s.kind !== "fixed_period" || s.to <= "2026-10-31"))
      .reduce((s, l) => s + l.amountKobo, 0n);
    expect(total).toBe(rate);
  });
});
