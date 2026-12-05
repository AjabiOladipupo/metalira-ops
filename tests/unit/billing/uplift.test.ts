import { describe, expect, it } from "vitest";

import {
  formatUpliftPercent,
  overtimeBelowRate,
  overtimeBelowRateWarning,
  parseUpliftPercent,
  upliftDateRefusal,
  upliftedLinesInput,
  upliftKobo,
  upliftRateLines,
  UPLIFT_MAX_BPS,
  UPLIFT_MIN_BPS,
} from "@/lib/billing/uplift";
import { jobAmount } from "@/lib/billing/job-amount";
import { priceWork } from "@/lib/billing/pricing";
import { MAX_RATE_KOBO, parseRateLine, type RateLine } from "@/lib/rate-cards";

/**
 * Slice L2.13 (Lira decision 47): a rate change by percent, line by line, in integer kobo, and
 * (decision 39) a job's amount from the invoice drafts' own pricing.
 */

function line(over: Partial<RateLine> & Pick<RateLine, "role" | "unit" | "rateKobo">): RateLine {
  return {
    band: "standard",
    currency: "NGN",
    otRateKobo: null,
    otMultiplierBps: null,
    serviceType: "services",
    whtRateBps: 0,
    ...over,
  };
}

describe("parseUpliftPercent", () => {
  it("reads percents as basis points", () => {
    expect(parseUpliftPercent("12")).toBe(1200);
    expect(parseUpliftPercent("+12%")).toBe(1200);
    expect(parseUpliftPercent(" -5 % ")).toBe(-500);
    expect(parseUpliftPercent("12.5%")).toBe(1250);
    expect(parseUpliftPercent("7.25")).toBe(725);
  });

  it("accepts the edges, -50% and +100%", () => {
    expect(parseUpliftPercent("-50%")).toBe(UPLIFT_MIN_BPS);
    expect(parseUpliftPercent("100%")).toBe(UPLIFT_MAX_BPS);
  });

  it("refuses 0, anything outside -50% to +100%, and anything else", () => {
    for (const text of [
      "0",
      "0%",
      "-0",
      "-50.01%",
      "100.01",
      "150%",
      "",
      "twelve",
      "12.345",
      "1e2",
      "12%%",
    ]) {
      expect(parseUpliftPercent(text), text).toBeNull();
    }
  });

  it("formats basis points back", () => {
    expect(formatUpliftPercent(1200)).toBe("+12%");
    expect(formatUpliftPercent(-550)).toBe("-5.5%");
    expect(formatUpliftPercent(1225)).toBe("+12.25%");
    expect(formatUpliftPercent(10_000)).toBe("+100%");
  });
});

describe("upliftKobo", () => {
  it("rounds half up once, in kobo", () => {
    // 12,345 kobo × 1.12 = 13,826.4 → 13,826.
    expect(upliftKobo(12_345n, 1200)).toBe(13_826n);
    // 125 kobo × 1.1 = 137.5 → 138 (half up).
    expect(upliftKobo(125n, 1000)).toBe(138n);
    // 125 kobo × 0.9 = 112.5 → 113 (half up on a cut too).
    expect(upliftKobo(125n, -1000)).toBe(113n);
    expect(upliftKobo(1_500_000n, 10_000)).toBe(3_000_000n);
    expect(upliftKobo(1_500_000n, -5_000)).toBe(750_000n);
  });

  it("refuses a fraction of a basis point", () => {
    expect(() => upliftKobo(100n, 12.5)).toThrow(RangeError);
  });
});

describe("upliftRateLines", () => {
  const shift = line({
    role: "Guard",
    band: "Night",
    unit: "shift",
    rateKobo: 1_500_000n,
    otRateKobo: 200_000n,
    whtRateBps: 500,
  });
  const hourly = line({
    role: "Supervisor",
    unit: "hour",
    rateKobo: 250_000n,
    otRateKobo: 375_000n,
    otMultiplierBps: 15_000,
  });
  const job = line({ role: "Logo design", unit: "job", rateKobo: 2_500_001n });

  it("moves every rate and overtime, rounding each line on its own", () => {
    const out = upliftRateLines([shift, hourly, job], { bps: 1200, overtime: true });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const [a, b, c] = out.lines.map((l) => l.after);
    expect(a).toMatchObject({ rateKobo: 1_680_000n, otRateKobo: 224_000n, otMultiplierBps: null });
    // The hourly line keeps its multiplier; overtime comes from the new rate (280,000 × 1.5).
    expect(b).toMatchObject({ rateKobo: 280_000n, otRateKobo: 420_000n, otMultiplierBps: 15_000 });
    // 2,500,001 × 1.12 = 2,800,001.12 → 2,800,001.
    expect(c).toMatchObject({ rateKobo: 2_800_001n, otRateKobo: null });
    // Role, band, unit, service type and WHT are kept.
    expect(a).toMatchObject({ role: "Guard", band: "Night", unit: "shift", whtRateBps: 500 });
    expect(out.lines.map((l) => l.before)).toEqual([shift, hourly, job]);
  });

  it("leaves overtime as it is when asked, dropping an hourly line's multiplier", () => {
    const out = upliftRateLines([shift, hourly], { bps: 1200, overtime: false });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const [a, b] = out.lines.map((l) => l.after);
    expect(a).toMatchObject({ rateKobo: 1_680_000n, otRateKobo: 200_000n });
    expect(b).toMatchObject({ rateKobo: 280_000n, otRateKobo: 375_000n, otMultiplierBps: null });
  });

  it("refuses a change outside the range, a card with no lines, and rates past the limit", () => {
    expect(upliftRateLines([shift], { bps: 0, overtime: true }).ok).toBe(false);
    expect(upliftRateLines([shift], { bps: UPLIFT_MAX_BPS + 1, overtime: true }).ok).toBe(false);
    expect(upliftRateLines([shift], { bps: UPLIFT_MIN_BPS - 1, overtime: true }).ok).toBe(false);
    expect(upliftRateLines([], { bps: 1200, overtime: true }).ok).toBe(false);
    const big = line({ role: "Fleet", unit: "month", rateKobo: MAX_RATE_KOBO });
    expect(upliftRateLines([big], { bps: 100, overtime: true })).toEqual({
      ok: false,
      reason: "A new rate would be outside ₦0.01 to ₦1,000,000,000.",
    });
    const tiny = line({ role: "Sticker", unit: "job", rateKobo: 1n });
    // 1 kobo × 0.5 = 0.5 → 1 (half up), never 0.
    const cut = upliftRateLines([tiny], { bps: -5000, overtime: true });
    expect(cut.ok && cut.lines[0]!.after.rateKobo).toBe(1n);
  });

  it("gives lines the rate editor reads back as the same lines", () => {
    const out = upliftRateLines([shift, hourly, job], { bps: 1250, overtime: true });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const inputs = upliftedLinesInput(out.lines);
    inputs.forEach((input, i) => {
      const parsed = parseRateLine(input);
      expect(parsed.ok, JSON.stringify(input)).toBe(true);
      if (!parsed.ok) return;
      const after = out.lines[i]!.after;
      expect(parsed.line).toMatchObject({
        role: after.role,
        unit: after.unit,
        rateKobo: after.rateKobo,
        otRateKobo: after.otRateKobo,
        otMultiplierBps: after.otMultiplierBps,
        serviceType: after.serviceType,
        whtRateBps: after.whtRateBps,
      });
    });
    const kept = upliftRateLines([hourly], { bps: 1250, overtime: false });
    expect(kept.ok && parseRateLine(upliftedLinesInput(kept.lines)[0]!).ok).toBe(true);
  });
});

describe("upliftDateRefusal", () => {
  it("takes only a day after today", () => {
    expect(upliftDateRefusal("2026-12-05", "2026-12-04")).toBeNull();
    expect(upliftDateRefusal("2026-12-04", "2026-12-04")).toMatch(/hasn't started/);
    expect(upliftDateRefusal("2026-11-30", "2026-12-04")).toMatch(/hasn't started/);
    expect(upliftDateRefusal("next month", "2026-12-04")).toMatch(/like 2027-01-01/);
  });
});

describe("overtimeBelowRate (review L4: a warning, never a block)", () => {
  const hourly = line({
    role: "Supervisor",
    unit: "hour",
    rateKobo: 250_000n,
    otRateKobo: 375_000n,
    otMultiplierBps: 15_000,
  });
  const shift = line({
    role: "Guard",
    band: "Night",
    unit: "shift",
    rateKobo: 1_500_000n,
    otRateKobo: 200_000n,
  });

  it("names an hourly line whose new overtime is below its new rate", () => {
    const moved = upliftRateLines([hourly, shift], { bps: 10_000, overtime: false });
    if (!moved.ok) throw new Error(moved.reason);
    // +100% with overtime left as it is: ₦5,000 an hour against ₦3,750 overtime an hour.
    expect(moved.lines[0]!.after).toMatchObject({ rateKobo: 500_000n, otRateKobo: 375_000n });
    const names = overtimeBelowRate(moved.lines.map((l) => l.after));
    expect(names).toEqual(["Supervisor (hour)"]);
    expect(overtimeBelowRateWarning(names)).toBe(
      "1 line would pay overtime below the normal rate: Supervisor (hour). Check before you confirm, or change overtime on the Rate card tab.",
    );
  });

  it("stays quiet when overtime moves too, at equal rates, and on shift lines", () => {
    const moved = upliftRateLines([hourly, shift], { bps: 10_000, overtime: true });
    if (!moved.ok) throw new Error(moved.reason);
    expect(overtimeBelowRate(moved.lines.map((l) => l.after))).toEqual([]);
    expect(overtimeBelowRate([{ ...hourly, otRateKobo: hourly.rateKobo }])).toEqual([]);
    expect(overtimeBelowRate([{ ...hourly, otRateKobo: null }])).toEqual([]);
    // Overtime is a rate an hour: a shift line's is meant to be below its rate a shift.
    expect(overtimeBelowRate([shift])).toEqual([]);
    expect(overtimeBelowRateWarning([])).toBeNull();
  });

  it("counts more than one line", () => {
    const other = { ...hourly, role: "Cleaner", otRateKobo: 100_000n };
    const names = overtimeBelowRate([{ ...hourly, otRateKobo: 1n }, other]);
    expect(overtimeBelowRateWarning(names)).toMatch(/^2 lines would pay overtime below/);
  });
});

describe("jobAmount", () => {
  const cards = [
    {
      id: "v1",
      effectiveFrom: "2026-09-01",
      effectiveTo: "2026-11-30",
      lines: [{ ...line({ role: "Logo design", unit: "job", rateKobo: 2_500_000n }), id: "v1:0" }],
    },
    {
      id: "v2",
      effectiveFrom: "2026-12-01",
      effectiveTo: null,
      lines: [{ ...line({ role: "Logo design", unit: "job", rateKobo: 2_800_000n }), id: "v2:0" }],
    },
  ];
  const job = {
    workDate: "2026-12-03",
    role: "Logo design",
    band: "",
    quantity: 3,
    siteId: "s1",
    siteName: "Kestrel Studio",
  };

  it("prices a job from the version in force that day, exactly as the invoice drafts do", () => {
    const out = jobAmount(job, cards, { id: "c1", endDate: null });
    expect(out).toMatchObject({ ok: true, amountKobo: 8_400_000n, unitRateKobo: 2_800_000n });
    const drafts = priceWork(
      [
        {
          id: "job",
          siteId: "s1",
          siteName: "Kestrel Studio",
          workDate: "2026-12-03",
          role: "Logo design",
          band: "",
          unit: "job",
          quantityMinutes: 0,
          otMinutes: 0,
          quantity: 3,
        },
      ],
      cards,
      { id: "c1", endDate: null },
    );
    expect(out.ok && out.line).toEqual(drafts.lines[0]);
    expect(
      jobAmount({ ...job, workDate: "2026-11-30" }, cards, { id: "c1", endDate: null }),
    ).toMatchObject({
      ok: true,
      amountKobo: 7_500_000n,
    });
  });

  it("says when there is no job rate or the day is after the contract's end", () => {
    expect(jobAmount({ ...job, role: "Website" }, cards, { id: "c1", endDate: null })).toEqual({
      ok: false,
      reason: "no_rate_line",
    });
    expect(jobAmount(job, cards, { id: "c1", endDate: "2026-12-02" })).toEqual({
      ok: false,
      reason: "after_contract_end",
    });
  });
});
