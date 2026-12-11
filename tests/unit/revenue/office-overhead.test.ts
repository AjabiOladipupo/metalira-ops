/**
 * Slice 7.7 whole-phase review (docs/PHASE_7.md "7.7 sign-off"):
 * - M1: costs tagged to an office and stock issued to one are overhead: they join the pool
 *   (`costPoolParts`), never an office row, so client sites carry their share and the company's
 *   totals still add up. The October fixture has no office costs, so it is unchanged; this adds
 *   an office cost, an office issue and return, and office equipment that went to costs.
 * - L2: an ops manager's partial office pay makes the overhead shares partial, with the note on
 *   the page and in Lira's `labourNotShownBecause`.
 * - L4: a role that shows Stores but hides Costs doesn't see materials (valued at cost).
 */
import { describe, expect, it } from "vitest";

import fixture from "../../../fixtures/revenue/site-pnl-2026-10.json";
import expected from "../../../fixtures/revenue/site-pnl-2026-10.expected.json";
import { accessFromRole } from "@/lib/access";
import { toKobo } from "@/lib/money";
import type { CostLine, CostTagKind } from "@/lib/revenue/costs";
import type { LabourBasis, LabourBucketKind } from "@/lib/revenue/labour";
import {
  LABOUR_TOTAL_PARTIAL_TEXT,
  assignDimensions,
  costParts,
  costPoolParts,
  isOfficeCost,
  labourParts,
  marginRow,
  materialParts,
  overheadParts,
  revenueParts,
  sitePnl,
  type MarginPart,
  type MaterialMovementInput,
  type RevenueLineInput,
} from "@/lib/revenue/margins";
import { allocateOverhead, type OverheadMonth, type PoolPart } from "@/lib/revenue/overhead";
import { labourWhy } from "@/server/lira/reads/revenue";
import {
  OVERHEAD_PARTIAL_TEXT,
  hiddenMeasures,
  marginNotes,
  marginsSeen,
} from "@/server/revenue/margins";

const OFFICE = "office-1";
const MONTH = fixture.month;

const officeCosts: CostLine[] = [
  {
    entryId: "e-office",
    originalId: "e-office",
    month: MONTH,
    categoryId: "cat-supplies",
    tagKind: "site",
    tagId: OFFICE,
    rebillable: false,
    amountKobo: 300_000n,
  },
  // Office equipment (over ₦100,000 a unit) that went to costs: the issue m-eq counts once, here.
  {
    entryId: "e-office-eq",
    originalId: "e-office-eq",
    month: MONTH,
    categoryId: "cat-equipment",
    tagKind: "site",
    tagId: OFFICE,
    rebillable: false,
    amountKobo: 1_250_000n,
  },
];

const officeMovements: MaterialMovementInput[] = [
  {
    id: "m-office-issue",
    kind: "issue",
    storeId: "store-1",
    itemId: "item-bleach",
    siteId: OFFICE,
    date: "2026-10-12",
    qtyMilli: -1_000n,
    valueKobo: -150_000n,
    costEntryId: null,
  },
  {
    id: "m-office-return",
    kind: "return",
    storeId: "store-1",
    itemId: "item-bleach",
    siteId: OFFICE,
    date: "2026-10-25",
    qtyMilli: 200n,
    valueKobo: 30_000n,
    costEntryId: null,
  },
  {
    id: "m-office-eq",
    kind: "issue",
    storeId: "store-1",
    itemId: "item-scrubber",
    siteId: OFFICE,
    date: "2026-10-08",
    qtyMilli: -1_000n,
    valueKobo: -15_000_000n,
    costEntryId: "e-office-eq",
  },
];

/** The October fixture with the office rows added, built as `loadMargins` builds it. */
function partsWithOffice(): { parts: MarginPart[]; pool: PoolPart[] } {
  const offices = new Set([OFFICE]);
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
  const costs: CostLine[] = [
    ...fixture.costs.map((c) => ({
      ...c,
      tagKind: c.tagKind as CostTagKind,
      amountKobo: toKobo(c.amountKobo),
    })),
    ...officeCosts,
  ];
  const movements: MaterialMovementInput[] = [
    ...fixture.materials.map((m) => ({
      ...m,
      kind: m.kind as "issue" | "return",
      qtyMilli: BigInt(m.qtyMilli),
      valueKobo: toKobo(m.valueKobo),
    })),
    ...officeMovements,
  ];
  const reversed = new Set(fixture.reversedCostEntryIds);
  const pool: PoolPart[] = [
    ...costPoolParts(costs, movements, reversed, offices),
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
    [MONTH],
    pool,
    fixture.overhead.bases.map((b) => ({ ...b, revenueKobo: toKobo(b.revenueKobo) })),
    [],
  );
  const parts = assignDimensions(
    [
      ...revenueParts(revenue),
      ...labourParts(labour),
      ...costParts(costs, offices),
      ...materialParts(movements, reversed, offices),
      ...overheadParts(overhead, new Set(), new Set()),
    ],
    {
      siteClient: new Map<string, string | null>([
        ...Object.entries(fixture.maps.siteClient),
        [OFFICE, null],
      ]),
      contractClient: new Map(Object.entries(fixture.maps.contractClient)),
    },
  );
  return { parts, pool };
}

describe("7.7 review M1: costs and stock at an office are overhead", () => {
  const { parts, pool } = partsWithOffice();
  // ₦3,000.00 cost + ₦1,500.00 issued − ₦300.00 returned + ₦12,500.00 equipment that went to costs.
  const officeExtra = 300_000n + 150_000n - 30_000n + 1_250_000n;

  it("puts the office's cost, net issues and equipment cost in the pool, each once", () => {
    const fromOffice = costPoolParts(officeCosts, officeMovements, new Set(), new Set([OFFICE]));
    expect(fromOffice).toEqual([
      { month: MONTH, source: "cost", categoryId: "cat-supplies", amountKobo: 300_000n },
      { month: MONTH, source: "cost", categoryId: "cat-equipment", amountKobo: 1_250_000n },
      { month: MONTH, source: "cost", categoryId: null, amountKobo: 150_000n },
      { month: MONTH, source: "cost", categoryId: null, amountKobo: -30_000n },
    ]);
    // Once the equipment cost is reversed, the issue counts as stock instead (never both).
    const reversed = costPoolParts(
      [],
      officeMovements,
      new Set(["e-office-eq"]),
      new Set([OFFICE]),
    );
    expect(reversed.map((p) => p.amountKobo)).toEqual([150_000n, -30_000n, 15_000_000n]);
    const poolTotal = pool.reduce((a, p) => a + p.amountKobo, 0n);
    expect(poolTotal).toBe(toKobo(expected.company.overheadKobo) + officeExtra);
  });

  it("gives the office no row of its own and its costs no site", () => {
    expect(parts.some((p) => p.siteId === OFFICE)).toBe(false);
    expect(isOfficeCost(officeCosts[0]!, new Set([OFFICE]))).toBe(true);
    expect(isOfficeCost({ tagKind: "site", tagId: "site-a" }, new Set([OFFICE]))).toBe(false);
  });

  it("shares it with the client sites by approved hours, to the kobo", () => {
    // Pool ₦256,700.01 shared 6,000 : 3,000 minutes, the odd kobo to the largest remainder.
    const a = sitePnl(parts, "site-a", MONTH);
    const b = sitePnl(parts, "site-b", MONTH);
    expect(a.overheadKobo).toBe(17_113_334n);
    expect(b.overheadKobo).toBe(8_556_667n);
    expect(a.overheadKobo! + b.overheadKobo!).toBe(
      toKobo(expected.company.overheadKobo) + officeExtra,
    );
    // Everything else at the client sites is as the expected file says.
    for (const [site, p] of [
      ["site-a", a],
      ["site-b", b],
    ] as const) {
      const want = expected.sites[site];
      expect(p.revenueKobo).toBe(toKobo(want.revenueKobo));
      expect(p.labourKobo).toBe(toKobo(want.labourKobo));
      expect(p.costsKobo).toBe(toKobo(want.costsKobo));
      expect(p.materialsKobo).toBe(toKobo(want.materialsKobo));
      expect(p.trueMarginKobo).toBe(toKobo(want.contributionMarginKobo) - (p.overheadKobo ?? 0n));
    }
  });

  it("keeps the company's totals adding up: the office's spend moves to overhead", () => {
    const company = marginRow(MONTH, parts);
    expect(company.figures.costs.kobo).toBe(toKobo(expected.company.costsKobo));
    expect(company.figures.materials.kobo).toBe(toKobo(expected.company.materialsKobo));
    expect(company.figures.overhead.kobo).toBe(toKobo(expected.company.overheadKobo) + officeExtra);
    expect(company.trueMargin.kobo).toBe(toKobo(expected.company.trueMarginKobo) - officeExtra);
  });
});

describe("7.7 review L2: partial office pay in the overhead share", () => {
  const month: OverheadMonth = {
    month: "2026-10-01",
    costKobo: 300n,
    officeLabourKobo: 900n,
    poolKobo: 1_200n,
    pools: [],
    unallocatedKobo: 0n,
    notShownKobo: 0n,
    sharesHidden: false,
    sites: [
      {
        month: "2026-10-01",
        siteId: "s1",
        approvedMinutes: 1,
        headcount: 1,
        revenueKobo: 0n,
        amountKobo: 1_200n,
      },
    ],
  };

  it("marks the shares partial, and never a hidden month", () => {
    const parts = overheadParts([month], new Set(), new Set(), new Set(["2026-10-01"]));
    expect(parts.map((p) => p.ref.kind === "overhead" && p.ref.partial)).toEqual([true]);
    expect(parts[0]!.amountKobo).toBe(1_200n);
    const hidden = overheadParts(
      [month],
      new Set(),
      new Set(["2026-10-01"]),
      new Set(["2026-10-01"]),
    );
    expect(hidden.length).toBeGreaterThan(0);
    expect(hidden.every((p) => p.ref.kind === "overhead" && !p.ref.partial)).toBe(true);
    expect(overheadParts([month], new Set(), new Set())[0]!.ref).toMatchObject({
      partial: false,
    });
  });

  it("says so under the margins and in Lira's labourNotShownBecause", () => {
    const parts = overheadParts([month], new Set(), new Set(), new Set(["2026-10-01"]));
    const seen = marginsSeen(accessFromRole("ops_manager"));
    const notes = marginNotes({ seen, parts, unpricedWorkers: 0 });
    expect(notes.find((n) => n.id === "overhead_partial")?.text).toBe(OVERHEAD_PARTIAL_TEXT);
    expect(labourWhy(parts)).toEqual([OVERHEAD_PARTIAL_TEXT]);
    // No partial office pay: no note.
    const whole = overheadParts([month], new Set(), new Set());
    expect(marginNotes({ seen, parts: whole, unpricedWorkers: 0 }).map((n) => n.id)).not.toContain(
      "overhead_partial",
    );
    expect(labourWhy(whole)).toEqual([]);
    expect(LABOUR_TOTAL_PARTIAL_TEXT).not.toBe(OVERHEAD_PARTIAL_TEXT);
  });
});

describe("7.7 review L4: Stores shown, Costs hidden", () => {
  const custom = (areas: ("revenue" | "invoices" | "stores" | "costs" | "payroll")[]) =>
    accessFromRole("custom", {
      role: { id: "00000000-0000-4000-8000-0000000000c7", name: "Stores clerk" },
      packs: ["finance"],
      areas,
      liraEnabled: true,
    });

  it("hides materials (valued at cost) and says why", () => {
    const seen = marginsSeen(custom(["revenue", "invoices", "stores"]));
    expect(seen.costs).toBe(false);
    expect(seen.materials).toBe(false);
    const hidden = hiddenMeasures(seen);
    expect(hidden.has("materials")).toBe(true);
    expect(hidden.has("overhead")).toBe(true);
    const notes = marginNotes({ seen, parts: [], unpricedWorkers: 0 });
    expect(notes.find((n) => n.id === "costs")?.text).toContain("materials (valued at cost)");
    // The "Stores are hidden" note would be wrong: Stores is shown.
    expect(notes.some((n) => n.id === "materials")).toBe(false);
  });

  it("shows materials when both are shown, and hides overhead when Stores is hidden", () => {
    const both = marginsSeen(custom(["revenue", "invoices", "stores", "costs", "payroll"]));
    expect(both.materials).toBe(true);
    expect(hiddenMeasures(both).has("materials")).toBe(false);
    const noStores = marginsSeen(custom(["revenue", "invoices", "costs", "payroll"]));
    expect(noStores.materials).toBe(false);
    // The pool holds stock issued to offices, which this role can't see: no share on a guess.
    expect(hiddenMeasures(noStores).has("overhead")).toBe(true);
    const notes = marginNotes({ seen: noStores, parts: [], unpricedWorkers: 0 });
    expect(notes.find((n) => n.id === "materials")?.text).toContain("Stores are hidden");
  });
});
