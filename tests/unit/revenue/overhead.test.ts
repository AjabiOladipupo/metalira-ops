import { describe, expect, it } from "vitest";

import fixture from "../../../fixtures/revenue/overhead.json";
import { sumKobo } from "@/lib/money";
import {
  allocateOverhead,
  basisOn,
  type OverheadBasis,
  type OverheadRule,
  type PoolPart,
  type SiteBasis,
} from "@/lib/revenue/overhead";

interface FixtureCase {
  name: string;
  months: string[];
  rules: OverheadRule[];
  parts: { month: string; source: string; categoryId: string | null; amountKobo: string }[];
  bases: {
    month: string;
    siteId: string;
    approvedMinutes: number;
    headcount: number;
    revenueKobo: string;
  }[];
  expected: {
    month: string;
    poolKobo: string;
    unallocatedKobo: string;
    shares: Record<string, string>;
  }[];
}

const cases = fixture.cases as FixtureCase[];

describe("allocateOverhead (fixtures/revenue/overhead.json)", () => {
  it.each(cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const parts: PoolPart[] = c.parts.map((p) => ({
      month: p.month,
      source: p.source === "office_labour" ? "office_labour" : "cost",
      categoryId: p.categoryId,
      amountKobo: BigInt(p.amountKobo),
    }));
    const bases: SiteBasis[] = c.bases.map((b) => ({ ...b, revenueKobo: BigInt(b.revenueKobo) }));
    const result = allocateOverhead(c.months, parts, bases, c.rules);
    expect(result.map((m) => m.month)).toEqual(c.months);
    for (const [i, want] of c.expected.entries()) {
      const got = result[i]!;
      expect(got.poolKobo.toString()).toBe(want.poolKobo);
      expect(got.unallocatedKobo.toString()).toBe(want.unallocatedKobo);
      expect(
        Object.fromEntries(got.sites.map((s) => [s.siteId, s.amountKobo!.toString()])),
      ).toEqual(want.shares);
      // The shares and what stays unallocated always add up to the pool.
      expect(sumKobo(got.sites.map((s) => s.amountKobo!)) + got.unallocatedKobo).toBe(got.poolKobo);
    }
  });
});

describe("basisOn", () => {
  const rules: OverheadRule[] = [
    {
      id: "a",
      categoryId: null,
      basis: "revenue",
      effectiveFrom: "2026-11-01",
      effectiveTo: null,
    },
    {
      id: "b",
      categoryId: "cat",
      basis: "headcount",
      effectiveFrom: "2026-12-01",
      effectiveTo: "2026-12-31",
    },
  ];
  it.each<[string | null, string, OverheadBasis]>([
    [null, "2026-10-01", "approved_hours"],
    [null, "2026-11-01", "revenue"],
    ["cat", "2026-11-01", "revenue"],
    ["cat", "2026-12-01", "headcount"],
    ["cat", "2027-01-01", "revenue"],
  ])("%s in %s follows %s", (category, month, basis) => {
    expect(basisOn(rules, category, month)).toBe(basis);
  });
});

describe("allocateOverhead edges", () => {
  it("shares a negative pool as the mirror of a positive one", () => {
    const [month] = allocateOverhead(
      ["2026-10-01"],
      [{ month: "2026-10-01", source: "cost", categoryId: "c", amountKobo: -100n }],
      [
        { month: "2026-10-01", siteId: "a", approvedMinutes: 1, headcount: 1, revenueKobo: 0n },
        { month: "2026-10-01", siteId: "b", approvedMinutes: 2, headcount: 1, revenueKobo: 0n },
      ],
      [],
    );
    expect(month!.sites.map((s) => s.amountKobo)).toEqual([-33n, -67n]);
  });

  it("shares a month whose reversal is bigger than its costs as negative shares, exactly (review L2)", () => {
    const [month] = allocateOverhead(
      ["2026-11-01"],
      [
        { month: "2026-11-01", source: "cost", categoryId: "rent", amountKobo: 1000n },
        { month: "2026-11-01", source: "cost", categoryId: "rent", amountKobo: -3001n },
      ],
      [
        { month: "2026-11-01", siteId: "a", approvedMinutes: 60, headcount: 1, revenueKobo: 0n },
        { month: "2026-11-01", siteId: "b", approvedMinutes: 120, headcount: 1, revenueKobo: 0n },
        { month: "2026-11-01", siteId: "c", approvedMinutes: 120, headcount: 1, revenueKobo: 0n },
      ],
      [],
    );
    expect(month!.poolKobo).toBe(-2001n);
    const shares = month!.sites.map((s) => s.amountKobo!);
    expect(shares).toEqual([-400n, -801n, -800n]);
    expect(shares.every((s) => s <= 0n)).toBe(true);
    expect(sumKobo(shares) + month!.unallocatedKobo).toBe(-2001n);
  });

  it("never shows a share when a basis is hidden from the reader (review M1)", () => {
    const [month] = allocateOverhead(
      ["2026-10-01"],
      [{ month: "2026-10-01", source: "cost", categoryId: "c", amountKobo: 900n }],
      [
        {
          month: "2026-10-01",
          siteId: "a",
          approvedMinutes: null,
          headcount: null,
          revenueKobo: 5n,
        },
      ],
      [],
      { hours: false, revenue: true },
    );
    expect(month!.sharesHidden).toBe(true);
    expect(month!.notShownKobo).toBe(900n);
    expect(month!.unallocatedKobo).toBe(0n);
    expect(month!.sites.map((s) => s.amountKobo)).toEqual([null]);
    expect(month!.pools).toEqual([
      { basis: "approved_hours", amountKobo: 900n, allocated: false, shown: false },
    ]);
  });

  it("reports an empty month with nothing in it", () => {
    const [month] = allocateOverhead(["2026-10-01"], [], [], []);
    expect(month).toMatchObject({ poolKobo: 0n, unallocatedKobo: 0n, sites: [], pools: [] });
  });
});
