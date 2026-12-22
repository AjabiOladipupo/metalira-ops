/** Slice 13.4: the dashboards' scales, axis labels, chosen bars and short amounts. */
import { describe, expect, it } from "vitest";

import { axisLabels, chartPercent, chartScale, pickBars } from "@/lib/charts";
import { formatNairaShort } from "@/lib/money";

const M = 100_000_000n; // ₦1m in kobo

describe("the scale", () => {
  it.each([
    [[10n * M, 3n * M]],
    [[-7n * M, 21n * M]],
    [[-5n * M, -2n * M]],
    [[1n]],
    [[-1n]],
    [[999_999_999_999_999n, 1n]],
  ])("holds zero and every value for %s", (values) => {
    const s = chartScale(values);
    expect(s.ticks).toContain(0n);
    expect(s.ticks.length).toBeGreaterThanOrEqual(2);
    expect(s.ticks.length).toBeLessThanOrEqual(7);
    for (const v of values) {
      expect(v >= s.min && v <= s.max).toBe(true);
      const at = chartPercent(v, s);
      expect(at).toBeGreaterThanOrEqual(0);
      expect(at).toBeLessThanOrEqual(100);
    }
  });

  it("draws all zeros, and nothing at all, as one line on ₦0", () => {
    for (const values of [[], [0n, 0n]]) {
      const s = chartScale(values);
      expect(s.ticks).toEqual([0n]);
      expect(chartPercent(0n, s)).toBe(0);
    }
  });

  it("labels every tick in one unit", () => {
    expect(axisLabels(chartScale([12n * M]).ticks)).toEqual(["₦0", "₦5m", "₦10m", "₦15m"]);
    expect(axisLabels([-M / 2n, 0n, M / 2n, M])).toEqual(["-₦0.5m", "₦0", "₦0.5m", "₦1m"]);
    expect(axisLabels([0n, 5_000_000n])).toEqual(["₦0", "₦50k"]);
    expect(axisLabels([0n, 50_000n])).toEqual(["₦0", "₦500"]);
  });
});

describe("the bars", () => {
  const row = (label: string, kobo: bigint | null) => ({ label, kobo });

  it("go highest first, with what isn't shown last by name, whatever its amount", () => {
    const { bars, left } = pickBars([
      row("Zed", null),
      row("B", -5n),
      row("Ade", null),
      row("A", 9n),
    ]);
    expect(bars.map((b) => b.label)).toEqual(["A", "B", "Ade", "Zed"]);
    expect(left).toBe(0);
  });

  it("never leave out a loss for space, and say how many are left", () => {
    const rows = [...Array(12)].map((_, i) => row(`S${i}`, BigInt(100 - i)));
    const { bars, left } = pickBars([...rows, row("Loss", -1n), row("Hidden", null)], 8);
    expect(bars).toHaveLength(8);
    expect(bars.at(-1)?.label).toBe("Loss");
    expect(left).toBe(6);
  });
});

describe("short amounts", () => {
  it.each([
    [0n, "₦0"],
    [4_500_000n, "₦45,000"],
    [99_999_949n, "₦999,999"],
    [M, "₦1.0m"],
    [1_005_000_000n, "₦10.1m"],
    [-70_000_000n, "-₦700,000"],
    [-270_000_000n, "-₦2.7m"],
    [99_994_999_999n, "₦999.9m"],
    [99_995_000_000n, "₦1.0bn"],
    [1_240n * M, "₦1.2bn"],
  ])("%s kobo is %s", (kobo, text) => {
    expect(formatNairaShort(kobo)).toBe(text);
  });
});
