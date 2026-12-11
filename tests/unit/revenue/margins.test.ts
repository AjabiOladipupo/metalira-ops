/**
 * Slice 7.5: margin maths (src/lib/revenue/margins.ts), in kobo.
 * - Done-when 1: fixtures/revenue/site-pnl-2026-10.json, each site's P&L equals posted invoices −
 *   loaded labour − logged costs − materials issued − overhead share to the kobo, the rows add up
 *   to the company's month, and the contracts' true margins add up too.
 * - Credit note lines (negative) lower revenue; an equipment issue that went to costs counts once;
 *   a hidden part makes every total and margin it feeds "Not shown"; contracts follow a site only
 *   when it served one; the ops manager's totals; the overhead's hidden and unshared parts.
 */
import { describe, expect, it } from "vitest";

import fixture from "../../../fixtures/revenue/site-pnl-2026-10.json";
import expected from "../../../fixtures/revenue/site-pnl-2026-10.expected.json";
import { toKobo } from "@/lib/money";
import type { CostLine, CostTagKind } from "@/lib/revenue/costs";
import type { LabourBasis, LabourBucketKind } from "@/lib/revenue/labour";
import {
  MAX_WORKER_SHARE_PERCENT,
  MIN_WORKERS_IN_TOTAL,
  NONE,
  assignDimensions,
  costParts,
  labourParts,
  labourTotalParts,
  marginRow,
  materialParts,
  overheadParts,
  revenueParts,
  siteTotalRule,
  sitePnl,
  summarise,
  trendMonths,
  type MarginPart,
  type MaterialMovementInput,
  type RevenueLineInput,
  type SitePnl,
} from "@/lib/revenue/margins";
import { allocateOverhead, type OverheadMonth, type PoolPart } from "@/lib/revenue/overhead";

function fixtureParts(): MarginPart[] {
  const month = fixture.month;
  const revenue: RevenueLineInput[] = fixture.revenue.map((r) => ({
    ...r,
    source: r.source as "invoice" | "credit_note",
    amountKobo: toKobo(r.amountKobo),
  }));
  const labour = fixture.labour.map((l) => ({
    ...l,
    bucket: l.bucket as LabourBucketKind,
    basis: l.basis as LabourBasis,
    costKobo: toKobo(l.costKobo),
  }));
  const costs: CostLine[] = fixture.costs.map((c) => ({
    ...c,
    tagKind: c.tagKind as CostTagKind,
    amountKobo: toKobo(c.amountKobo),
  }));
  const movements: MaterialMovementInput[] = fixture.materials.map((m) => ({
    ...m,
    kind: m.kind as "issue" | "return",
    qtyMilli: BigInt(m.qtyMilli),
    valueKobo: toKobo(m.valueKobo),
  }));
  // The overhead pool as the server builds it: overhead costs plus office pay.
  const pool: PoolPart[] = [
    ...costs
      .filter((c) => c.tagKind === "overhead")
      .map((c) => ({
        month: c.month,
        source: "cost" as const,
        categoryId: c.categoryId,
        amountKobo: c.amountKobo,
      })),
    ...labour
      .filter((l) => l.bucket === "office")
      .map((l) => ({
        month: l.month,
        source: "office_labour" as const,
        categoryId: null,
        amountKobo: l.costKobo,
      })),
  ];
  const overhead = allocateOverhead(
    [month],
    pool,
    fixture.overhead.bases.map((b) => ({ ...b, revenueKobo: toKobo(b.revenueKobo) })),
    [],
  );
  return assignDimensions(
    [
      ...revenueParts(revenue),
      ...labourParts(labour),
      ...costParts(costs),
      ...materialParts(movements, new Set(fixture.reversedCostEntryIds)),
      ...overheadParts(overhead, new Set(), new Set()),
    ],
    {
      siteClient: new Map(Object.entries(fixture.maps.siteClient)),
      contractClient: new Map(Object.entries(fixture.maps.contractClient)),
    },
  );
}

function asStrings(p: SitePnl) {
  const s = (v: bigint | null) => (v === null ? null : v.toString());
  return {
    revenueKobo: s(p.revenueKobo),
    labourKobo: s(p.labourKobo),
    costsKobo: s(p.costsKobo),
    materialsKobo: s(p.materialsKobo),
    overheadKobo: s(p.overheadKobo),
    labourMarginKobo: s(p.labourMarginKobo),
    contributionMarginKobo: s(p.contributionMarginKobo),
    trueMarginKobo: s(p.trueMarginKobo),
    estimate: p.estimate,
  };
}

/**
 * Review L1: each measure of a site's P&L summed straight from the fixture's raw arrays, without
 * the module's parts, so the done-when isn't checked against sitePnl's own outputs. `none` is what
 * has no client site. Overhead is the pool (overhead costs + office pay) shared by approved
 * minutes, rounded down with the odd kobo to the largest remainder (ties to the earlier site).
 */
function independent(siteId: string) {
  const at = (s: string | null) => (siteId === NONE ? s === null : s === siteId);
  const sum = (xs: readonly string[]) => xs.reduce((a, x) => a + BigInt(x), 0n);
  const revenue = sum(fixture.revenue.filter((r) => at(r.siteId)).map((r) => r.amountKobo));
  const labour = sum(
    fixture.labour
      .filter((l) => l.bucket !== "office" && at(l.bucket === "site" ? l.siteId : null))
      .map((l) => l.costKobo),
  );
  const costs = sum(
    fixture.costs
      .filter((c) => c.tagKind !== "overhead" && at(c.tagKind === "site" ? c.tagId : null))
      .map((c) => c.amountKobo),
  );
  const reversed = new Set<string>(fixture.reversedCostEntryIds);
  const materials = -sum(
    fixture.materials
      .filter((m) => m.costEntryId === null || reversed.has(m.costEntryId))
      .filter((m) => at(m.siteId))
      .map((m) => m.valueKobo),
  );
  const pool =
    sum(fixture.costs.filter((c) => c.tagKind === "overhead").map((c) => c.amountKobo)) +
    sum(fixture.labour.filter((l) => l.bucket === "office").map((l) => l.costKobo));
  const bases = [...fixture.overhead.bases].sort((a, b) =>
    a.siteId < b.siteId ? -1 : a.siteId > b.siteId ? 1 : 0,
  );
  const minutes = bases.reduce((a, b) => a + BigInt(b.approvedMinutes), 0n);
  const floors = bases.map((b) => (pool * BigInt(b.approvedMinutes)) / minutes);
  const rems = bases.map((b) => (pool * BigInt(b.approvedMinutes)) % minutes);
  let left = pool - floors.reduce((a, x) => a + x, 0n);
  const order = rems
    .map((r, i) => ({ r, i }))
    .sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i } of order) {
    if (left === 0n) break;
    floors[i] = floors[i]! + 1n;
    left -= 1n;
  }
  const idx = bases.findIndex((b) => b.siteId === siteId);
  const overhead = idx < 0 ? 0n : floors[idx]!;
  return { revenue, labour, costs, materials, overhead };
}

describe("done-when 1: a site's P&L for October 2026", () => {
  const parts = fixtureParts();

  it.each(Object.entries(expected.sites))("matches the expected file for %s", (siteId, want) => {
    const got = sitePnl(parts, siteId, expected.month);
    expect(asStrings(got)).toEqual(want);
  });

  it.each(Object.keys(expected.sites))(
    "is posted invoices − payroll cost − logged costs − materials − overhead for %s, each worked out from the fixture's own rows",
    (siteId) => {
      const want = independent(siteId);
      const p = sitePnl(parts, siteId, expected.month);
      expect(p.revenueKobo).toBe(want.revenue);
      expect(p.labourKobo).toBe(want.labour);
      expect(p.costsKobo).toBe(want.costs);
      expect(p.materialsKobo).toBe(want.materials);
      expect(p.overheadKobo).toBe(want.overhead);
      expect(p.trueMarginKobo).toBe(
        want.revenue - want.labour - want.costs - want.materials - want.overhead,
      );
    },
  );

  it("adds the sites up to the company's month, to the kobo", () => {
    const company = marginRow(expected.month, parts);
    const want = expected.company;
    expect(company.figures.revenue.kobo).toBe(toKobo(want.revenueKobo));
    expect(company.figures.labour.kobo).toBe(toKobo(want.labourKobo));
    expect(company.figures.costs.kobo).toBe(toKobo(want.costsKobo));
    expect(company.figures.materials.kobo).toBe(toKobo(want.materialsKobo));
    expect(company.figures.overhead.kobo).toBe(toKobo(want.overheadKobo));
    expect(company.labourMargin.kobo).toBe(toKobo(want.labourMarginKobo));
    expect(company.contributionMargin.kobo).toBe(toKobo(want.contributionMarginKobo));
    expect(company.trueMargin.kobo).toBe(toKobo(want.trueMarginKobo));
    expect(company.trueMargin.estimate).toBe(want.estimate);
    const sites = summarise(parts, "site");
    expect(sites.map((r) => r.key)).toEqual(["site-a", "site-b", NONE]);
    expect(sites.reduce((sum, r) => sum + r.trueMargin.kobo!, 0n)).toBe(company.trueMargin.kobo);
    // The whole overhead pool (rent and office pay) is shared, none left.
    expect(company.figures.overhead.kobo).toBe(6_000_001n + 18_000_000n);
  });

  it("puts a site's costs on its only contract, and the contracts add up", () => {
    const contracts = summarise(parts, "contract");
    expect(
      Object.fromEntries(contracts.map((r) => [r.key, r.trueMargin.kobo?.toString()])),
    ).toEqual(
      Object.fromEntries(
        Object.entries(expected.contracts).map(([key, v]) => [key, v.trueMarginKobo]),
      ),
    );
    const clients = summarise(parts, "client");
    expect(clients.reduce((sum, r) => sum + r.trueMargin.kobo!, 0n)).toBe(
      toKobo(expected.company.trueMarginKobo),
    );
  });
});

const rev = (over: Partial<RevenueLineInput>): RevenueLineInput => ({
  lineKey: "i|1",
  month: "2026-10-01",
  source: "invoice",
  invoiceId: "inv",
  invoiceNumber: "INV-1",
  creditNoteNumber: null,
  clientId: "k",
  contractId: "c1",
  siteId: "s1",
  description: "Work",
  amountKobo: 100_000n,
  ...over,
});

describe("revenue", () => {
  it("adds credit note lines, which are stored negative", () => {
    const parts = revenueParts([
      rev({}),
      rev({ lineKey: "c|1", source: "credit_note", amountKobo: -30_000n }),
    ]);
    expect(marginRow("s1", parts).figures.revenue.kobo).toBe(70_000n);
  });
});

describe("materials", () => {
  const issue: MaterialMovementInput = {
    id: "m1",
    kind: "issue",
    storeId: "st",
    itemId: "it",
    siteId: "s1",
    date: "2026-10-05",
    qtyMilli: -1000n,
    valueKobo: -15_000_000n,
    costEntryId: "e1",
  };
  const back: MaterialMovementInput = {
    ...issue,
    id: "m2",
    kind: "return",
    date: "2026-10-20",
    qtyMilli: 1000n,
    valueKobo: 15_000_000n,
    costEntryId: null,
  };

  it("counts equipment that went to costs once, as the cost", () => {
    expect(materialParts([issue], new Set())).toEqual([]);
  });

  it("counts it as materials once its cost is reversed, so a return nets it", () => {
    const parts = materialParts([issue, back], new Set(["e1"]));
    expect(parts.map((p) => p.amountKobo)).toEqual([15_000_000n, -15_000_000n]);
    expect(marginRow("s1", parts).figures.materials.kobo).toBe(0n);
  });
});

describe("what the reader can't see", () => {
  it("makes every total and margin a hidden part feeds 'Not shown', never a guess", () => {
    const parts: MarginPart[] = [
      ...revenueParts([rev({})]),
      ...labourTotalParts([
        {
          month: "2026-10-01",
          bucket: "site",
          siteId: "s1",
          costKobo: null,
          reason: "few_workers",
          partial: false,
        },
      ]),
    ];
    const row = marginRow("s1", parts);
    expect(row.figures.revenue.kobo).toBe(100_000n);
    expect(row.figures.labour.kobo).toBeNull();
    expect(row.labourMargin.kobo).toBeNull();
    expect(row.contributionMargin.kobo).toBeNull();
    expect(row.trueMargin.kobo).toBeNull();
  });

  it("hides a whole measure the role can't read, even with no lines", () => {
    const row = marginRow("s1", revenueParts([rev({})]), new Set(["labour"]));
    expect(row.figures.labour.kobo).toBeNull();
    expect(row.trueMargin.kobo).toBeNull();
    expect(row.figures.costs.kobo).toBe(0n);
  });

  it("gives the ops manager a site's total, never the office's", () => {
    const parts = labourTotalParts([
      {
        month: "2026-10-01",
        bucket: "site",
        siteId: "s1",
        costKobo: 9_000_000n,
        reason: null,
        partial: true,
      },
      {
        month: "2026-10-01",
        bucket: "office",
        siteId: null,
        costKobo: 1_000n,
        reason: null,
        partial: false,
      },
      {
        month: "2026-10-01",
        bucket: "unallocated",
        siteId: null,
        costKobo: null,
        reason: "few_workers",
        partial: false,
      },
    ]);
    expect(parts).toHaveLength(2);
    // A partial total is shown as it is, with its note; never ₦0 for what is left out.
    expect(parts[0]!.ref).toMatchObject({ kind: "labour_total", partial: true });
    expect(marginRow("s1", partsAt(parts, "s1")).figures.labour.kobo).toBe(9_000_000n);
    expect(marginRow(NONE, partsAt(parts, null)).figures.labour.kobo).toBeNull();
  });

  it("leaves office pay out of a site's labour (it is overhead)", () => {
    const parts = labourParts([
      {
        workerId: "w",
        month: "2026-10-01",
        bucket: "office",
        siteId: null,
        contractId: null,
        periodStart: "2026-10-01",
        approvedMinutes: 480,
        costKobo: 50_000n,
        basis: "actual",
        runId: "r",
      },
    ]);
    expect(parts).toEqual([]);
  });
});

describe("the ops manager's site total rule (review M1)", () => {
  it("needs 3 workers with pay above ₦0: a worker with nothing there doesn't count", () => {
    expect(siteTotalRule([100n, 100n, 0n])).toEqual({ costKobo: null, reason: "few_workers" });
    expect(siteTotalRule([100n, 100n])).toEqual({ costKobo: null, reason: "few_workers" });
    expect(MIN_WORKERS_IN_TOTAL).toBe(3);
  });

  it("hides a total one worker is more than half of, even with two small others", () => {
    // One worker carries almost all the minutes; two did 30 minutes each.
    expect(siteTotalRule([9_400_000n, 300_000n, 300_000n])).toEqual({
      costKobo: null,
      reason: "dominant",
    });
    expect(siteTotalRule([501n, 250n, 249n])).toEqual({ costKobo: null, reason: "dominant" });
    expect(MAX_WORKER_SHARE_PERCENT).toBe(50);
  });

  it("shows a balanced total, and exactly half is still balanced", () => {
    expect(siteTotalRule([100n, 100n, 100n])).toEqual({ costKobo: 300n, reason: null });
    expect(siteTotalRule([500n, 250n, 250n])).toEqual({ costKobo: 1_000n, reason: null });
  });
});

function partsAt(parts: MarginPart[], siteId: string | null) {
  return parts.filter((p) => p.siteId === siteId);
}

describe("overhead parts", () => {
  const month: OverheadMonth = {
    month: "2026-10-01",
    costKobo: 300n,
    officeLabourKobo: 0n,
    poolKobo: 300n,
    pools: [],
    unallocatedKobo: 100n,
    notShownKobo: 0n,
    sharesHidden: false,
    sites: [
      {
        month: "2026-10-01",
        siteId: "s1",
        approvedMinutes: 1,
        headcount: 1,
        revenueKobo: 0n,
        amountKobo: 200n,
      },
    ],
  };

  it("keeps what no site took apart, so the month still adds up", () => {
    const parts = overheadParts([month], new Set(), new Set());
    expect(parts.map((p) => [p.siteId, p.amountKobo])).toEqual([
      ["s1", 200n],
      [null, 100n],
    ]);
  });

  it("shows no share when office pay is hidden, and marks estimated office pay", () => {
    const hidden = overheadParts([month], new Set(), new Set(["2026-10-01"]));
    expect(hidden.every((p) => p.amountKobo === null)).toBe(true);
    const estimate = overheadParts([month], new Set(["2026-10-01"]), new Set());
    expect(estimate.every((p) => p.estimate)).toBe(true);
  });

  it("shows no share when the basis is hidden from the reader", () => {
    const parts = overheadParts(
      [
        {
          ...month,
          unallocatedKobo: 0n,
          notShownKobo: 300n,
          sharesHidden: true,
          sites: [{ ...month.sites[0]!, amountKobo: null }],
        },
      ],
      new Set(),
      new Set(),
    );
    expect(parts.map((p) => p.amountKobo)).toEqual([null]);
  });
});

describe("contracts and clients", () => {
  it("leaves a site's costs off any contract when it served two that month", () => {
    const parts = assignDimensions(
      [
        ...revenueParts([rev({}), rev({ lineKey: "i|2", contractId: "c2" })]),
        ...costParts([
          {
            entryId: "e",
            originalId: "e",
            month: "2026-10-01",
            categoryId: "cat",
            tagKind: "site",
            tagId: "s1",
            rebillable: false,
            amountKobo: 500n,
          },
        ]),
      ],
      { siteClient: new Map([["s1", "k"]]), contractClient: new Map() },
    );
    const cost = parts.find((p) => p.measure === "costs")!;
    expect(cost.contractId).toBeNull();
    expect(cost.clientId).toBe("k");
    expect(summarise(parts, "contract").map((r) => r.key)).toEqual(["c1", "c2", NONE]);
  });
});

describe("trend", () => {
  it("lists the 6 months to the month, oldest first", () => {
    expect(trendMonths("2026-03-01")).toEqual([
      "2025-10-01",
      "2025-11-01",
      "2025-12-01",
      "2026-01-01",
      "2026-02-01",
      "2026-03-01",
    ]);
  });
});
