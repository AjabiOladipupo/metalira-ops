import { describe, expect, it } from "vitest";

import {
  CLOCK_INS,
  columnOf,
  COLUMNS,
  mapRuns,
  rowOf,
  ROWS,
} from "@/components/marketing/landing/nigeria";
import { nextTab } from "@/components/marketing/landing/product-tabs";
import {
  INVOICES,
  LAST_RUN,
  leftOver,
  MONTH,
  outstanding,
  OWED,
  PAY_DIFFERENCE,
  PAY_RUN,
  PAYSLIP,
  SITES,
  sum,
} from "@/components/marketing/landing/sample";

describe("Nigeria in dots (slice LP.4)", () => {
  const { land, river } = mapRuns();
  const has = (runs: typeof land, lon: number, lat: number) =>
    runs.some(([row, from, to]) => {
      const col = columnOf(lon);
      return row === rowOf(lat) && col >= from && col <= to;
    });

  it("holds the cities it lights and leaves the neighbours and the sea out", () => {
    for (const { city, at } of CLOCK_INS) {
      expect(has(land, at[0], at[1]) || has(river, at[0], at[1]), city).toBe(true);
    }
    for (const [name, lon, lat] of [
      ["Cotonou", 2.2, 6.37],
      ["Niamey", 2.11, 13.51],
      ["Douala", 9.7, 4.05],
      ["Garoua", 13.4, 9.3],
      ["Gulf of Guinea", 4.5, 5.0],
    ] as const) {
      expect(has(land, lon, lat), name).toBe(false);
    }
  });

  it("stays inside its grid and is light", () => {
    const dots = land.reduce((n, [, from, to]) => n + to - from + 1, 0);
    expect(dots).toBeGreaterThan(1_000);
    for (const [row, from, to] of [...land, ...river]) {
      expect(row).toBeLessThan(ROWS);
      expect(from).toBeGreaterThanOrEqual(0);
      expect(to).toBeLessThan(COLUMNS);
    }
    expect(land.length + river.length).toBeLessThan(200);
  });
});

describe("the sample company's figures agree across the pictures", () => {
  it("the pay run's difference is who joined, left and changed", () => {
    expect(LAST_RUN.net + PAY_DIFFERENCE).toBe(PAY_RUN.net);
    expect(LAST_RUN.people + PAY_RUN.joined.people - PAY_RUN.left.people).toBe(PAY_RUN.people);
  });

  it("the sites add up to the month, and exactly one is losing money", () => {
    expect(sum(SITES.map(leftOver))).toBe(leftOver(MONTH));
    expect(SITES.filter((s) => leftOver(s) < 0n).map((s) => s.site)).toEqual(["Tin Can Yard"]);
  });

  it("October's invoices are October's billing plus 7.5% VAT, and Owed is their balances", () => {
    const october = INVOICES.filter((i) => i.period.endsWith("Oct 2026"));
    expect(sum(october.map((i) => i.total))).toBe((MONTH.billed * 1075n) / 1000n);
    expect(OWED.kobo).toBe(sum(INVOICES.map(outstanding)));
  });

  it("the payslip's tax and pension follow the 2026 rules the app uses", () => {
    const gross = sum(PAYSLIP.earned.map(([, k]) => k));
    const [paye, pension] = PAYSLIP.takenOut.map(([, k]) => k) as [bigint, bigint];
    expect(pension).toBe((gross * 8n) / 100n);
    const rentRelief = 72_000_00n;
    const taxable = (gross - pension) * 12n - rentRelief - 800_000_00n;
    expect(paye).toBe((taxable * 15n) / 100n / 12n);
  });
});

describe("the landing's tabs", () => {
  it("move with the arrows and wrap, with Home and End", () => {
    expect(nextTab("ArrowRight", 6, 7)).toBe(0);
    expect(nextTab("ArrowLeft", 0, 7)).toBe(6);
    expect(nextTab("ArrowDown", 1, 4)).toBe(2);
    expect(nextTab("Home", 3, 7)).toBe(0);
    expect(nextTab("End", 3, 7)).toBe(6);
    expect(nextTab("Enter", 3, 7)).toBeNull();
  });
});
