/**
 * Slice 6.0: pricing (docs/PHASE_6.md decision 4). Hourly lines round once per line, overtime
 * with and without the line's overtime rate, a rate change mid-month splits lines, held-out units
 * and their reasons, fixed-monthly proration from a go-live on the 14th and across a rate change,
 * WHT per line with the facility-management split, manual lines and disbursements.
 */
import { describe, expect, it } from "vitest";

import { billingPeriods } from "@/lib/billing/periods";
import {
  formatPeriod,
  manualLine,
  priceFixedMonthly,
  priceWork,
  priceWorkUnits,
  type PricingRateCard,
  type PricingRateLine,
  type PricingWorkUnit,
} from "@/lib/billing/pricing";
import { invoiceTotals } from "@/lib/billing/totals";

import { kobo } from "./golden-work";

function line(over: Partial<PricingRateLine> & Pick<PricingRateLine, "id">): PricingRateLine {
  return {
    role: "Guard",
    band: "Day",
    unit: "shift",
    rateKobo: kobo(12500),
    currency: "NGN",
    otRateKobo: null,
    otMultiplierBps: null,
    serviceType: "services",
    whtRateBps: 200,
    ...over,
  };
}

function card(
  id: string,
  from: string,
  to: string | null,
  lines: PricingRateLine[],
): PricingRateCard {
  return { id, effectiveFrom: from, effectiveTo: to, lines };
}

function unit(id: string, workDate: string, over: Partial<PricingWorkUnit> = {}): PricingWorkUnit {
  return {
    id,
    siteId: "s1",
    siteName: "Lekki Gate B",
    workDate,
    role: "Guard",
    band: "Day",
    unit: "shift",
    quantityMinutes: 720,
    otMinutes: 0,
    ...over,
  };
}

const CONTRACT = { id: "ctr-1", endDate: null };

describe("hourly lines", () => {
  it("round once per line, not per Work Unit", () => {
    // ₦1,000.01 an hour; three 20-minute visits: per unit 33,334 kobo × 3 = 100,002, but the line
    // is 60 min × 100,001 ÷ 60 = 100,001 exactly.
    const cards = [
      card("v1", "2026-01-01", null, [line({ id: "h", unit: "hour", rateKobo: 100001n })]),
    ];
    const units = [1, 2, 3].map((d) =>
      unit(`u${d}`, `2026-10-0${d}`, { unit: "hour", quantityMinutes: 20 }),
    );
    const [only] = priceWorkUnits(units, cards, CONTRACT);
    expect(only?.amountKobo).toBe(100001n);
    expect(only?.quantity).toBe("60 min");
  });

  it("round half up at the line's final value", () => {
    // 1 minute at ₦0.30 an hour = 0.5 kobo, rounds up to 1.
    const cards = [
      card("v1", "2026-01-01", null, [line({ id: "h", unit: "hour", rateKobo: 30n })]),
    ];
    const [only] = priceWorkUnits(
      [unit("u1", "2026-10-01", { unit: "hour", quantityMinutes: 1 })],
      cards,
      CONTRACT,
    );
    expect(only?.amountKobo).toBe(1n);
  });
});

describe("overtime", () => {
  it("bills Σ OT minutes × the line's own overtime rate ÷ 60 as its own line", () => {
    const cards = [
      card("v1", "2026-01-01", null, [
        line({ id: "n", band: "Night", rateKobo: kobo(15000), otRateKobo: 187_550n }),
      ]),
    ];
    const units = [
      unit("a", "2026-10-01", { band: "Night", otMinutes: 45 }),
      unit("b", "2026-10-02", { band: "Night", otMinutes: 50 }),
    ];
    const { lines, heldOut } = priceWork(units, cards, CONTRACT);
    expect(heldOut).toEqual([]);
    // 95 min × 187,550 ÷ 60 = 296,954.17 → 296,954 (rounded once).
    expect(lines.map((l) => [l.unit, l.amountKobo])).toEqual([
      ["shift", kobo(30000)],
      ["overtime_hour", 296_954n],
    ]);
    expect(lines[1]?.sources).toEqual([
      { kind: "work_unit", workUnitId: "a", minutes: 0, otMinutes: 45 },
      { kind: "work_unit", workUnitId: "b", minutes: 0, otMinutes: 50 },
    ]);
    expect(lines[0]?.sources[0]).toEqual({
      kind: "work_unit",
      workUnitId: "a",
      minutes: 720,
      otMinutes: 0,
    });
  });

  it("bills no overtime when the line has no overtime rate, and holds the unit out for it", () => {
    const cards = [card("v1", "2026-01-01", null, [line({ id: "d" })])];
    const { lines, heldOut } = priceWork(
      [unit("a", "2026-10-01", { otMinutes: 60 })],
      cards,
      CONTRACT,
    );
    expect(lines.map((l) => [l.unit, l.amountKobo])).toEqual([["shift", kobo(12500)]]);
    expect(heldOut).toEqual([
      {
        workUnitId: "a",
        reason: "no_ot_rate",
        workDate: "2026-10-01",
        rateKey: { role: "Guard", band: "Day", unit: "shift" },
      },
    ]);
  });
});

describe("units with no minutes (slice 6.10)", () => {
  const cards = [
    card("v1", "2026-01-01", null, [
      line({ id: "d", otRateKobo: kobo(1875) }),
      line({ id: "h", unit: "hour", rateKobo: kobo(1500) }),
      line({ id: "v", role: "Patrol", band: "", unit: "visit" }),
    ]),
  ];

  it("holds out a shift, an hour and a visit with 0 normal and 0 overtime minutes", () => {
    const { lines, heldOut } = priceWork(
      [
        unit("ok", "2026-10-01"),
        unit("s0", "2026-10-02", { quantityMinutes: 0 }),
        unit("h0", "2026-10-03", { unit: "hour", quantityMinutes: 0 }),
        unit("v0", "2026-10-04", { role: "Patrol", band: "", unit: "visit", quantityMinutes: 0 }),
      ],
      cards,
      CONTRACT,
    );
    expect(lines.map((l) => [l.unit, l.amountKobo])).toEqual([["shift", kobo(12500)]]);
    expect(heldOut.map((h) => [h.workUnitId, h.reason, h.workDate])).toEqual([
      ["s0", "no_minutes", "2026-10-02"],
      ["h0", "no_minutes", "2026-10-03"],
      ["v0", "no_minutes", "2026-10-04"],
    ]);
  });

  it("still bills an overtime-only shift as its overtime, and a job by quantity", () => {
    const { lines, heldOut } = priceWork(
      [
        unit("ot", "2026-10-01", { quantityMinutes: 0, otMinutes: 60 }),
        unit("j", "2026-10-02", {
          role: "Deep clean",
          band: "standard",
          unit: "job",
          quantityMinutes: 0,
          quantity: 2,
        }),
      ],
      [
        card("v1", "2026-01-01", null, [
          line({ id: "d", otRateKobo: kobo(1875) }),
          line({ id: "j", role: "Deep clean", band: "standard", unit: "job" }),
        ]),
      ],
      CONTRACT,
    );
    expect(heldOut).toEqual([]);
    expect(lines.map((l) => [l.unit, l.amountKobo])).toEqual([
      ["overtime_hour", kobo(1875)],
      ["job", kobo(25000)],
    ]);
  });
});

describe("rate card versions", () => {
  it("split lines where the rate changes mid-month, each priced at the version in force that day", () => {
    const cards = [
      card("v1", "2026-01-01", "2026-10-15", [line({ id: "d1" })]),
      card("v2", "2026-10-16", null, [line({ id: "d2", rateKobo: kobo(13000), whtRateBps: 500 })]),
    ];
    const units = ["2026-10-14", "2026-10-15", "2026-10-16", "2026-10-31"].map((d, i) =>
      unit(`u${i}`, d),
    );
    const { lines } = priceWork(units, cards, CONTRACT, { from: "2026-10-01", to: "2026-10-31" });
    expect(
      lines.map((l) => [
        l.rateCardId,
        l.rateLineId,
        l.quantity,
        l.amountKobo,
        l.whtRateBps,
        l.expectedWhtKobo,
      ]),
    ).toEqual([
      ["v1", "d1", "2", kobo(25000), 200, kobo(500)],
      ["v2", "d2", "2", kobo(26000), 500, kobo(1300)],
    ]);
  });

  it("holds out a unit with no line on that day's version, one before any version, and one after the end", () => {
    const cards = [card("v1", "2026-10-05", null, [line({ id: "d" })])];
    const units = [
      unit("ok", "2026-10-05"),
      unit("night", "2026-10-14", { band: "Night" }),
      unit("early", "2026-10-04"),
      unit("late", "2026-11-02"),
    ];
    const { lines, heldOut } = priceWork(units, cards, { id: "c", endDate: "2026-10-31" });
    expect(lines).toHaveLength(1);
    expect(heldOut.map((h) => [h.workUnitId, h.reason])).toEqual([
      ["night", "no_rate_line"],
      ["early", "no_rate_line"],
      ["late", "after_contract_end"],
    ]);
  });

  it("groups by site, and a unit listed twice is refused", () => {
    const cards = [card("v1", "2026-01-01", null, [line({ id: "d" })])];
    const units = [
      unit("a", "2026-10-01", { siteId: "s2", siteName: "Victoria Island" }),
      unit("b", "2026-10-01"),
      unit("c", "2026-10-02"),
    ];
    const lines = priceWorkUnits(units, cards, CONTRACT);
    expect(lines.map((l) => [l.description.split(" · ").at(-1), l.quantity])).toEqual([
      ["Lekki Gate B", "2"],
      ["Victoria Island", "1"],
    ]);
    expect(() =>
      priceWork([unit("a", "2026-10-01"), unit("a", "2026-10-02")], cards, CONTRACT),
    ).toThrow(/twice/);
  });

  it("prices visits by count and recorded jobs by quantity", () => {
    const cards = [
      card("v1", "2026-01-01", null, [
        line({ id: "v", role: "Patrol", band: "standard", unit: "visit", rateKobo: kobo(8000) }),
        line({ id: "j", role: "Deep clean", band: "standard", unit: "job", rateKobo: kobo(45000) }),
      ]),
    ];
    const units = [
      unit("v1", "2026-10-01", { role: "Patrol", band: "", unit: "visit" }),
      unit("v2", "2026-10-02", { role: "Patrol", band: "standard", unit: "visit" }),
      unit("j1", "2026-10-03", { role: "Deep clean", band: "standard", unit: "job", quantity: 3 }),
    ];
    const lines = priceWorkUnits(units, cards, CONTRACT);
    expect(lines.map((l) => [l.description, l.quantity, l.amountKobo, l.sourceSummary])).toEqual([
      ["Patrol visits, 1–2 Oct 2026 · Lekki Gate B", "2", kobo(16000), "2 approved visits"],
      ["Deep clean jobs, 3 Oct 2026 · Lekki Gate B", "3", kobo(135000), "1 recorded job"],
    ]);
  });
});

describe("fixed monthly", () => {
  const card1 = card("v1", "2026-01-01", null, [
    line({ id: "m", role: "Cleaning", band: "standard", unit: "month", rateKobo: kobo(396000) }),
  ]);

  it("prorates a go-live on the 14th by calendar days: ₦396,000 × 18 ÷ 31", () => {
    const [period] = billingPeriods(
      { billingFrequency: "monthly", goLiveDate: "2026-10-14", endDate: null },
      "2026-10-31",
    );
    expect(period).toEqual({ from: "2026-10-14", to: "2026-10-31" });
    const { lines } = priceFixedMonthly({ id: "c", endDate: null }, [card1], period!);
    // 39,600,000 × 18 ÷ 31 = 22,993,548.39 → 22,993,548 kobo.
    expect(lines.map((l) => [l.description, l.quantity, l.amountKobo])).toEqual([
      ["Cleaning, 14–31 Oct 2026", "18 of 31 days", 22_993_548n],
    ]);
  });

  it("splits the month by version when the rate changes inside it", () => {
    const cards = [
      card("v1", "2026-01-01", "2026-10-15", [
        line({
          id: "m1",
          role: "Cleaning",
          band: "standard",
          unit: "month",
          rateKobo: kobo(310000),
        }),
      ]),
      card("v2", "2026-10-16", null, [
        line({
          id: "m2",
          role: "Cleaning",
          band: "standard",
          unit: "month",
          rateKobo: kobo(341000),
        }),
      ]),
    ];
    const { lines } = priceFixedMonthly({ id: "c", endDate: null }, cards, {
      from: "2026-10-01",
      to: "2026-10-31",
    });
    expect(lines.map((l) => [l.rateCardId, l.quantity, l.amountKobo])).toEqual([
      ["v1", "15 of 31 days", kobo(150000)],
      ["v2", "16 of 31 days", kobo(176000)],
    ]);
    expect(lines.map((l) => l.sources[0])).toEqual([
      { kind: "fixed_period", contractId: "c", from: "2026-10-01", to: "2026-10-15" },
      { kind: "fixed_period", contractId: "c", from: "2026-10-16", to: "2026-10-31" },
    ]);
  });

  it("stops at the end date and lists days with no version as unpriced", () => {
    const cards = [
      card("v1", "2026-10-05", null, [
        line({
          id: "m",
          role: "Cleaning",
          band: "standard",
          unit: "month",
          rateKobo: kobo(310000),
        }),
      ]),
    ];
    const { lines, unpriced } = priceFixedMonthly({ id: "c", endDate: "2026-10-20" }, cards, {
      from: "2026-10-01",
      to: "2026-10-31",
    });
    expect(lines.map((l) => [l.quantity, l.amountKobo])).toEqual([["16 of 31 days", kobo(160000)]]);
    expect(unpriced).toEqual([
      { from: "2026-10-01", to: "2026-10-04", reason: "no_rate_card" },
      { from: "2026-10-21", to: "2026-10-31", reason: "after_contract_end" },
    ]);
  });

  it("splits WHT for facility management: ₦900,000 at 2% and ₦100,000 at 5% = ₦23,000", () => {
    const fm = card("v1", "2026-01-01", null, [
      line({
        id: "svc",
        role: "Facility services",
        band: "standard",
        unit: "month",
        rateKobo: kobo(900000),
      }),
      line({
        id: "fee",
        role: "Management fee",
        band: "standard",
        unit: "month",
        rateKobo: kobo(100000),
        serviceType: "management_fee",
        whtRateBps: 500,
      }),
    ]);
    const { lines } = priceFixedMonthly({ id: "c", endDate: null }, [fm], {
      from: "2026-10-01",
      to: "2026-10-31",
    });
    expect(lines.map((l) => l.expectedWhtKobo)).toEqual([kobo(18000), kobo(5000)]);
    const t = invoiceTotals(
      lines,
      { treatment: "standard", rateBps: 750 },
      { deductsWht: "expected", withholdsVat: false },
    );
    expect(t.expectedWhtKobo).toBe(kobo(23000));
  });
});

describe("manual lines and disbursements", () => {
  const conditions = {
    clientNamedInvoice: true,
    clientLiable: true,
    atCost: true,
    onClientInstruction: true,
  };

  it("a disbursement meeting all 4 agency conditions carries no VAT and no WHT", () => {
    const l = manualLine({
      description: "Generator diesel (client's invoice)",
      quantity: 1,
      unitRateKobo: kobo(80000),
      serviceType: "other",
      reason: "Bought for the client",
      disbursement: conditions,
    });
    expect([l.vatable, l.whtRateBps, l.expectedWhtKobo, l.serviceType]).toEqual([
      false,
      0,
      0n,
      "reimbursed_cost",
    ]);
    expect(l.sources).toEqual([
      { kind: "manual", reason: "Bought for the client", disbursement: true },
    ]);
    const t = invoiceTotals(
      [l],
      { treatment: "standard", rateBps: 750 },
      { deductsWht: "expected", withholdsVat: false },
    );
    expect([t.subtotalKobo, t.vatableKobo, t.vatKobo, t.totalKobo]).toEqual([
      kobo(80000),
      0n,
      0n,
      kobo(80000),
    ]);
  });

  it("one missing condition makes it an ordinary line with VAT on the whole of it", () => {
    const l = manualLine({
      description: "Diesel",
      quantity: 2,
      unitRateKobo: kobo(40000),
      serviceType: "reimbursed_cost",
      reason: "Marked up",
      disbursement: { ...conditions, atCost: false },
    });
    expect([l.vatable, l.whtRateBps, l.amountKobo]).toEqual([true, 0, kobo(80000)]);
    const t = invoiceTotals(
      [l],
      { treatment: "standard", rateBps: 750 },
      { deductsWht: "expected", withholdsVat: false },
    );
    expect(t.vatKobo).toBe(kobo(6000));
  });

  it("takes the service type's WHT default: recruitment fee 5%, reimbursed cost 0%", () => {
    const fee = manualLine({
      description: "Placement fee",
      quantity: 1,
      unitRateKobo: kobo(250000),
      serviceType: "recruitment_fee",
      reason: "Hire",
    });
    expect([fee.whtRateBps, fee.expectedWhtKobo]).toEqual([500, kobo(12500)]);
    const cost = manualLine({
      description: "Taxi",
      quantity: 1,
      unitRateKobo: kobo(5000),
      serviceType: "reimbursed_cost",
      reason: "Trip",
    });
    expect([cost.whtRateBps, cost.expectedWhtKobo, cost.vatable]).toEqual([0, 0n, true]);
  });

  it("refuses a zero rate and a fractional quantity", () => {
    expect(() =>
      manualLine({
        description: "x",
        quantity: 1,
        unitRateKobo: 0n,
        serviceType: "other",
        reason: "r",
      }),
    ).toThrow();
    expect(() =>
      manualLine({
        description: "x",
        quantity: 1.5,
        unitRateKobo: 1n,
        serviceType: "other",
        reason: "r",
      }),
    ).toThrow();
  });
});

describe("formatPeriod", () => {
  it("names a period in a month, across months and across years", () => {
    expect(formatPeriod({ from: "2026-10-01", to: "2026-10-31" })).toBe("1–31 Oct 2026");
    expect(formatPeriod({ from: "2026-10-26", to: "2026-11-08" })).toBe("26 Oct – 8 Nov 2026");
    expect(formatPeriod({ from: "2026-12-28", to: "2027-01-03" })).toBe("28 Dec 2026 – 3 Jan 2027");
    expect(formatPeriod({ from: "2026-10-14", to: "2026-10-14" })).toBe("14 Oct 2026");
  });
});
