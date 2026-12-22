/**
 * The October 2026 fixture (fixtures/revenue/site-pnl-2026-10.json) as margin parts, for every test
 * that must agree with slice 7.5's P&L to the kobo.
 */
import fixture from "../../../fixtures/revenue/site-pnl-2026-10.json";
import { toKobo } from "@/lib/money";
import type { CostLine, CostTagKind } from "@/lib/revenue/costs";
import type { LabourBasis, LabourBucketKind } from "@/lib/revenue/labour";
import {
  assignDimensions,
  costParts,
  labourParts,
  materialParts,
  overheadParts,
  revenueParts,
  type MarginPart,
  type MaterialMovementInput,
  type RevenueLineInput,
} from "@/lib/revenue/margins";
import { allocateOverhead, type PoolPart } from "@/lib/revenue/overhead";

export function fixtureParts(): MarginPart[] {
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
