/**
 * Slice 7.0: the labour cost split (src/lib/revenue/labour.ts). The fixture
 * fixtures/revenue/labour-split.json is shared with the SQL (`private.labour_cost_split`, checked in
 * tests/rls/labour-cost.test.ts), so both give the same kobo.
 */
import { describe, expect, it } from "vitest";

import golden from "../../../fixtures/october-2026-golden.json";
import fixture from "../../../fixtures/revenue/labour-split.json";
import { parseNairaToKobo, sumKobo } from "@/lib/money";
import {
  allocateLabourCost,
  bucketOf,
  bucketSortKey,
  labourBuckets,
  monthOf,
  splitPayslipCost,
  type LabourLine,
} from "@/lib/revenue/labour";

interface Case {
  name: string;
  worker?: string;
  costKobo: string;
  fallbackMonth: string;
  lines: LabourLine[];
  expected: {
    month: string;
    bucket: string;
    siteId: string | null;
    contractId: string | null;
    minutes: number;
    costKobo: string;
  }[];
}

const cases = fixture.cases as Case[];
const A = "a0000000-0000-4000-8000-00000000000a";
const B = "a0000000-0000-4000-8000-00000000000b";
const OFFICE = "a0000000-0000-4000-8000-00000000000f";

const line = (over: Partial<LabourLine>): LabourLine => ({
  workDate: "2026-10-01",
  siteId: A,
  siteKind: "client",
  contractId: null,
  minutes: 60,
  ...over,
});

describe("labour cost split fixture", () => {
  it.each(cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const shares = splitPayslipCost(BigInt(c.costKobo), c.lines, c.fallbackMonth);
    expect(shares.map((s) => ({ ...s, costKobo: s.costKobo.toString() }))).toEqual(c.expected);
    expect(sumKobo(shares.map((s) => s.costKobo))).toBe(BigInt(c.costKobo));
  });

  it("takes each golden worker's cost from the October golden run", () => {
    const byName = new Map(golden.workers.map((w) => [w.name, w.employer_cost]));
    const goldenCases = cases.filter((c) => c.worker);
    expect(goldenCases.length).toBe(6);
    for (const c of goldenCases) {
      const naira = byName.get(c.worker ?? "");
      expect(naira, c.worker).toBeDefined();
      expect(BigInt(c.costKobo)).toBe(parseNairaToKobo(String(naira)));
    }
    // The six shares together are the run's employer cost.
    const all = goldenCases.flatMap((c) =>
      splitPayslipCost(BigInt(c.costKobo), c.lines, c.fallbackMonth).map((s) => s.costKobo),
    );
    expect(sumKobo(all)).toBe(parseNairaToKobo(String(golden.totals.employer_cost)));
  });
});

describe("allocation", () => {
  it("one site gets the whole cost", () => {
    const shares = splitPayslipCost(
      1_344_000_00n,
      [line({ minutes: 480 }), line({ minutes: 1 })],
      "2026-10-01",
    );
    expect(shares).toHaveLength(1);
    expect(shares[0]?.costKobo).toBe(1_344_000_00n);
    expect(shares[0]?.minutes).toBe(481);
  });

  it("three sites add up to the kobo, whatever the minutes", () => {
    for (const cost of [1n, 2n, 7n, 99_999n, 13_440_001n, 9_007_199_254_740_993n]) {
      const shares = splitPayslipCost(
        cost,
        [
          line({ siteId: A, minutes: 7 }),
          line({ siteId: B, minutes: 13 }),
          line({ siteId: "a0000000-0000-4000-8000-00000000000c", minutes: 1439 }),
        ],
        "2026-10-01",
      );
      expect(shares).toHaveLength(3);
      expect(sumKobo(shares.map((s) => s.costKobo))).toBe(cost);
    }
  });

  it("office minutes go to overhead with no site or contract", () => {
    const shares = splitPayslipCost(
      1000n,
      [
        line({
          siteId: OFFICE,
          siteKind: "office",
          contractId: "c0000000-0000-4000-8000-000000000001",
          minutes: 300,
        }),
        line({ siteId: A, minutes: 100 }),
      ],
      "2026-10-01",
    );
    const office = shares.find((s) => s.bucket === "office");
    expect(office).toMatchObject({ siteId: null, contractId: null, minutes: 300, costKobo: 750n });
    expect(shares.find((s) => s.bucket === "site")?.costKobo).toBe(250n);
  });

  it("zero minutes put the whole cost in the fallback month, unallocated", () => {
    expect(splitPayslipCost(500n, [line({ minutes: 0 })], "2026-10-19")).toEqual([
      {
        month: "2026-10-01",
        bucket: "unallocated",
        siteId: null,
        contractId: null,
        minutes: 0,
        costKobo: 500n,
      },
    ]);
    expect(allocateLabourCost(500n, [], "2026-11-01")[0]?.month).toBe("2026-11-01");
  });

  it("splits a period across calendar months", () => {
    const shares = splitPayslipCost(
      3n,
      [
        line({ workDate: "2026-09-30", minutes: 60 }),
        line({ workDate: "2026-10-01", minutes: 60 }),
      ],
      "2026-10-01",
    );
    expect(shares.map((s) => [s.month, s.costKobo])).toEqual([
      ["2026-09-01", 2n],
      ["2026-10-01", 1n],
    ]);
  });

  it("an estimate and an actual of the same cost split the same way", () => {
    const lines = [line({ siteId: A, minutes: 481 }), line({ siteId: B, minutes: 479 })];
    const actual = splitPayslipCost(9_520_000n, lines, "2026-10-01");
    const estimate = allocateLabourCost(9_520_000n, labourBuckets(lines), "2026-10-01");
    expect(estimate).toEqual(actual);
  });

  it("rounding edges: ties go to the earlier bucket, bigger remainders first", () => {
    const three = [
      line({ siteId: B, minutes: 1 }),
      line({ siteId: A, minutes: 1 }),
      line({ siteId: OFFICE, siteKind: "office", minutes: 1 }),
    ];
    // Order by key: office, then site A, then site B.
    expect(
      splitPayslipCost(2n, three, "2026-10-01").map((s) => [s.bucket, s.siteId, s.costKobo]),
    ).toEqual([
      ["office", null, 1n],
      ["site", A, 1n],
      ["site", B, 0n],
    ]);
    expect(splitPayslipCost(0n, three, "2026-10-01").every((s) => s.costKobo === 0n)).toBe(true);
  });

  it("refuses bad minutes and duplicate buckets", () => {
    expect(() => labourBuckets([line({ minutes: -1 })])).toThrow(RangeError);
    expect(() => labourBuckets([line({ minutes: 1.5 })])).toThrow(RangeError);
    const b = {
      month: "2026-10-01",
      bucket: "site" as const,
      siteId: A,
      contractId: null,
      minutes: 1,
    };
    expect(() => allocateLabourCost(1n, [b, { ...b }], "2026-10-01")).toThrow(RangeError);
  });
});

describe("buckets", () => {
  it("maps days to buckets", () => {
    expect(bucketOf({ siteId: null, siteKind: null, contractId: "x" })).toEqual({
      bucket: "unallocated",
      siteId: null,
      contractId: null,
    });
    expect(bucketOf({ siteId: OFFICE, siteKind: "office", contractId: null }).bucket).toBe(
      "office",
    );
    expect(bucketOf({ siteId: A, siteKind: "client", contractId: "c" })).toEqual({
      bucket: "site",
      siteId: A,
      contractId: "c",
    });
  });

  it("builds the same sort key as the SQL", () => {
    expect(
      bucketSortKey({ month: "2026-10-01", bucket: "site", siteId: A, contractId: null }),
    ).toBe(`2026-10-01|site|${A}|`);
    expect(monthOf("2026-02-28")).toBe("2026-02-01");
    expect(() => monthOf("2026-2-1")).toThrow(RangeError);
  });
});
