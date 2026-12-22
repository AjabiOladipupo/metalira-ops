/**
 * Slice 13.12: the Costs dashboard's figures. Direct and overheads add up to "Costs logged" under
 * every filter, "To rebill" is 7.4's waiting list, and "How this fits Money overview" equals that
 * page's "Other costs" to the kobo or isn't shown.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import fixture from "../../../fixtures/revenue/site-pnl-2026-10.json";
import { CostFitTable } from "@/app/app/costs/_components/cost-fit-table";
import { CostsOverview } from "@/app/app/costs/_components/costs-overview";
import type { RebillableCost } from "@/lib/billing/rebill";
import { sumKobo, toKobo } from "@/lib/money";
import {
  COST_TAG_KINDS,
  costLines,
  type CostEntryForLines,
  type CostLine,
  type CostTagKind,
} from "@/lib/revenue/costs";
import {
  costCards,
  filterCostLines,
  fitWithOverview,
  notAtASite,
  toRebill,
  waitingFigure,
  type OfficeMonth,
  type CostFilter,
  type WaitingFigure,
} from "@/lib/revenue/cost-dashboard";
import { marginRow, type Figure, type Measure } from "@/lib/revenue/margins";
import { buildOverview, moneyRow } from "@/lib/revenue/overview";
import { plainSay } from "@/lib/words";

import { fixtureParts } from "./fixture-parts";

const OCT = "2026-10-01";
const ALL: CostFilter = { siteId: null, categoryId: null, tag: null, rebillable: null };
const SITES = new Map([
  ["gate", { office: false }],
  ["yard", { office: false }],
  ["hq", { office: true }],
]);

const entry = (id: string, over: Partial<CostEntryForLines>): CostEntryForLines => ({
  id,
  categoryId: "supplies",
  amountKobo: 1_000_001n,
  schedule: "one_off",
  startMonth: OCT,
  endMonth: null,
  spreadMonths: null,
  tagKind: "site",
  tagId: "gate",
  rebillable: false,
  reversesId: null,
  ...over,
});

const ENTRIES: CostEntryForLines[] = [
  entry("a", { rebillable: true }),
  entry("b", { schedule: "spread", spreadMonths: 7, startMonth: "2026-08-01", tagId: "yard" }),
  entry("c", { schedule: "recurring_monthly", startMonth: "2026-06-01", tagId: "hq" }),
  entry("d", { tagKind: "overhead", tagId: null, categoryId: "rent", amountKobo: 6_000_001n }),
  entry("e", { tagKind: "client", tagId: "k1", rebillable: true, amountKobo: 333n }),
  entry("f", { tagKind: "contract", tagId: "c1", amountKobo: 77_777n }),
  entry("g", { tagKind: "worker", tagId: "w1", categoryId: "rent", amountKobo: 5n }),
  // Logged twice and reversed: it counts for nothing.
  entry("h", { schedule: "spread", spreadMonths: 3, tagId: "hq" }),
  entry("i", {
    schedule: "spread",
    spreadMonths: 3,
    tagId: "hq",
    amountKobo: -1_000_001n,
    reversesId: "h",
  }),
];
const lines = costLines(ENTRIES, OCT, OCT);

describe("the cards", () => {
  it("add direct and overheads up to the total under every filter", () => {
    let checked = 0;
    for (const siteId of [null, "gate", "yard", "hq"]) {
      for (const categoryId of [null, "supplies", "rent"]) {
        for (const tag of [null, ...COST_TAG_KINDS]) {
          for (const rebillable of [null, true, false]) {
            const kept = filterCostLines(lines, { siteId, categoryId, tag, rebillable });
            const cards = costCards(kept, SITES);
            expect(cards.total).toBe(sumKobo(kept.map((l) => l.amountKobo)));
            expect((cards.direct ?? -1n) + (cards.overheads ?? -1n)).toBe(cards.total);
            checked += 1;
          }
        }
      }
    }
    expect(checked).toBe(4 * 3 * 6 * 3);
  });

  it("counts a cost at an office as an overhead, and spreads and reversals by the month", () => {
    // 1,000,001 over 7 months: 142,857 and 2 left for the first two, so October's is 142,857.
    const spread = 142_857n;
    expect(costCards(lines, SITES)).toEqual({
      total: 1_000_001n + spread + 1_000_001n + 6_000_001n + 333n + 77_777n + 5n,
      direct: 1_000_001n + spread + 333n + 77_777n + 5n,
      overheads: 1_000_001n + 6_000_001n,
      atOffices: 1_000_001n,
    });
    expect(costCards(filterCostLines(lines, { ...ALL, siteId: "hq" }), SITES)).toMatchObject({
      total: 1_000_001n,
      direct: 0n,
      overheads: 1_000_001n,
    });
  });

  it("doesn't guess the split when a cost is at a site the reader can't see", () => {
    const cards = costCards(lines, new Map([["gate", { office: false }]]));
    expect(cards).toMatchObject({ direct: null, overheads: null });
    expect(cards.total).toBe(costCards(lines, SITES).total);
  });

  it("says what a site filter leaves out, as the other filters see it", () => {
    expect(notAtASite(lines, ALL)).toBeNull();
    expect(notAtASite(lines, { ...ALL, siteId: "gate" })).toEqual({
      total: 6_000_001n + 333n + 77_777n + 5n,
      overheads: 6_000_001n,
    });
    expect(notAtASite(lines, { ...ALL, siteId: "gate", categoryId: "supplies" })).toEqual({
      total: 333n + 77_777n,
      overheads: 0n,
    });
    expect(notAtASite(lines, { ...ALL, siteId: "gate", tag: "site" })).toBeNull();
  });
});

describe("to rebill", () => {
  const waits = (over: Partial<RebillableCost>): RebillableCost => ({
    sourceKind: "cost_entry",
    costEntryId: "a",
    stockMovementId: null,
    costMonth: OCT,
    itemDate: "2026-10-14",
    billDate: "2026-10-14",
    contractId: "c1",
    siteId: "gate",
    costKobo: 1_000_001n,
    description: "Radio repair",
    serviceType: "services",
    whtRateBps: 0,
    waitingReason: null,
    ...over,
  });
  const stock = waits({
    sourceKind: "stock_movement",
    costEntryId: null,
    stockMovementId: "m1",
    costMonth: null,
    costKobo: 70_000n,
  });
  const waiting = [
    waits({}),
    waits({ costEntryId: "e", siteId: null, costKobo: 333n, waitingReason: "no_contract" }),
    stock,
    // Another month's, by the cost's month and by the day the stock went out.
    waits({ costEntryId: "b", costMonth: "2026-09-01", itemDate: "2026-09-30" }),
    { ...stock, itemDate: "2026-09-30" },
  ];
  const entries = new Map(ENTRIES.map((e) => [e.id, e]));
  const at = (over: Partial<CostFilter>) => toRebill(waiting, entries, OCT, { ...ALL, ...over });

  it("adds up the month's whole costs and materials, waiting for a contract or not", () => {
    expect(at({})).toEqual({
      total: 1_000_001n + 333n + 70_000n,
      materials: 70_000n,
      materialsLeftOut: 0n,
      notAtASite: 0n,
    });
    expect(at({ siteId: "gate" }).total).toBe(1_070_001n);
    expect(at({ siteId: "yard" }).total).toBe(0n);
    expect(at({ rebillable: true })).toEqual(at({}));
    expect(at({ rebillable: false }).total).toBe(0n);
  });

  it("leaves materials out of a category or For filter, and says how much", () => {
    expect(at({ categoryId: "supplies" })).toEqual({
      total: 1_000_334n,
      materials: 0n,
      materialsLeftOut: 70_000n,
      notAtASite: 0n,
    });
    expect(at({ tag: "client" }).total).toBe(333n);
    expect(at({ categoryId: "rent" }).total).toBe(0n);
  });

  it("says what a site filter leaves out, as the other filters see it (review L1)", () => {
    expect(at({ siteId: "gate" }).notAtASite).toBe(333n);
    expect(at({ siteId: "hq" })).toMatchObject({ total: 0n, notAtASite: 333n });
    expect(at({ siteId: "gate", tag: "client" }).notAtASite).toBe(333n);
    expect(at({ siteId: "gate", tag: "site" }).notAtASite).toBe(0n);
    expect(at({ siteId: "gate", rebillable: false }).notAtASite).toBe(0n);
  });

  it("couldn't be read when a cost was logged between the two reads (review L5)", () => {
    const read = { state: "read" as const, costs: waiting, storesHidden: false };
    const filter = { ...ALL, categoryId: "supplies" };
    expect(() => toRebill(waiting, new Map(), OCT, filter)).toThrow();
    expect(waitingFigure(read, new Map(), OCT, filter)).toEqual({ state: "failed" });
    expect(waitingFigure(read, entries, OCT, filter)).toMatchObject({
      state: "read",
      total: 1_000_334n,
    });
    expect(waitingFigure({ state: "hidden" }, entries, OCT, ALL)).toEqual({ state: "hidden" });
  });
});

describe("how it fits Money overview", () => {
  const costs: CostLine[] = fixture.costs.map((c) => ({
    ...c,
    tagKind: c.tagKind as CostTagKind,
    amountKobo: toKobo(c.amountKobo),
  }));
  const officePay = sumKobo(
    fixture.labour.filter((l) => l.bucket === "office").map((l) => toKobo(l.costKobo)),
  );
  const overviewOf = (siteId: string | null, hidden: Measure[] = []) =>
    buildOverview({
      parts: fixtureParts(),
      hidden: new Set(hidden),
      months: [OCT],
      month: OCT,
      view: "site",
      filter: { siteId, clientId: null },
      pay: new Map(),
    });
  const pool = sumKobo([
    officePay,
    ...costs.filter((c) => c.tagKind === "overhead").map((c) => c.amountKobo),
  ]);
  const offices: OfficeMonth = {
    materialsKobo: 0n,
    payKobo: officePay,
    poolKobo: pool,
    byHours: true,
  };
  const loggedAt = (siteId: string | null) =>
    sumKobo(filterCostLines(costs, { ...ALL, siteId }).map((l) => l.amountKobo));
  const amounts = (lines: ReturnType<typeof fitWithOverview>) =>
    Object.fromEntries((lines ?? []).map((l) => [l.id, l.figure.kobo]));

  it("adds costs logged, materials and office pay up to that page's other costs", () => {
    const overview = overviewOf(null);
    const lines = fitWithOverview({ logged: loggedAt(null), overview, offices, siteId: null });
    const { logged, materials, office_pay, other } = amounts(lines);
    expect(officePay).toBe(18_000_000n);
    expect([logged, office_pay, other]).toEqual([
      loggedAt(null),
      officePay,
      overview.total.other.kobo,
    ]);
    expect(logged! + materials! + office_pay!).toBe(overview.total.other.kobo);
  });

  it("does the same at each client site, with its share of overheads", () => {
    for (const siteId of ["site-a", "site-b"]) {
      const overview = overviewOf(siteId);
      const lines = fitWithOverview({ logged: loggedAt(siteId), overview, offices, siteId });
      const f = amounts(lines);
      expect(f.other).toBe(overview.total.other.kobo);
      expect(f.logged! + f.materials! + f.overhead_share!).toBe(f.other);
      expect(lines!.map((l) => l.id)).toEqual(["logged", "materials", "overhead_share", "other"]);
    }
  });

  it("gives no answer rather than a second one when the parts don't add up", () => {
    const overview = overviewOf(null);
    expect(
      fitWithOverview({ logged: loggedAt(null) + 1n, overview, offices, siteId: null }),
    ).toBeNull();
  });

  it("hides office pay and the sum it would give away, together", () => {
    const logged = loggedAt(null);
    for (const [hidden, given] of [
      [["labour", "overhead"], { ...offices, payKobo: null, poolKobo: null }],
      [["materials", "overhead"], { ...offices, materialsKobo: null, poolKobo: null }],
    ] as [Measure[], OfficeMonth][]) {
      const lines = fitWithOverview({
        logged,
        overview: overviewOf(null, hidden),
        offices: given,
        siteId: null,
      });
      expect(amounts(lines)).toMatchObject({ logged, office_pay: null, other: null });
    }
    const at = fitWithOverview({
      logged: loggedAt("site-a"),
      overview: overviewOf("site-a", ["labour", "overhead"]),
      offices: { ...offices, payKobo: null, poolKobo: null },
      siteId: "site-a",
    });
    expect(amounts(at)).toMatchObject({ overhead_share: null, other: null });
  });

  const fig = (kobo: bigint | null, marks: Partial<Figure> = {}): Figure => ({
    kobo,
    estimate: false,
    lines: 0,
    ...marks,
  });
  /** One site's or the company's lines, from figures given by hand. */
  const fit = (overhead: Figure, siteId: string | null, given: Partial<OfficeMonth> = {}) => {
    const row = marginRow(OCT, [], new Set());
    const figures = { ...row.figures, costs: fig(500n), materials: fig(0n), overhead };
    return (
      fitWithOverview({
        logged: 500n,
        overview: {
          total: { ...moneyRow({ ...row, figures }) },
          margins: { total: { ...row, figures }, rows: [], trend: [] },
        },
        offices: { materialsKobo: 0n, payKobo: 0n, poolKobo: 0n, byHours: true, ...given },
        siteId,
      }) ?? []
    );
  };
  const shown = (lines: ReturnType<typeof fit>) =>
    Object.fromEntries(
      renderToStaticMarkup(createElement(CostFitTable, { lines, say: plainSay }))
        .split("<tr ")
        .slice(1)
        .map((row) => [
          /fit-(\w+)/.exec(row)?.[1],
          row
            .slice(row.indexOf("<td"))
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim(),
        ]),
    );

  it("carries that page's marks, and marks the sum when any part is marked (review L3)", () => {
    expect(shown(fit(fig(0n, { approvedOnly: true }), "site-a"))).toMatchObject({
      logged: "₦5.00",
      overhead_share: "₦0.00 Approved days only",
      other: "₦5.00 Approved days only",
    });
    // A share with nothing behind it yet doesn't mark Money overview's sum; this page's it does.
    expect(shown(fit(fig(0n, { estimate: true }), "site-a"))).toMatchObject({
      other: "₦5.00 Estimate",
    });
    expect(shown(fit(fig(0n), "site-a"))).toMatchObject({ other: "₦5.00" });
  });

  it("says why a part is nothing instead of ₦0.00 (review L4)", () => {
    expect(shown(fit(fig(0n, { estimate: true }), null))).toMatchObject({
      office_pay: "None worked out yet",
      other: "₦5.00 Estimate",
    });
    expect(shown(fit(fig(0n), null)).office_pay).toBe("None this month");
    const share = (given: Partial<OfficeMonth>) => shown(fit(fig(0n), "site-a", given));
    expect(share({ poolKobo: 900n }).overhead_share).toBe("Not shared yet: no approved hours");
    expect(share({ poolKobo: 900n, byHours: false }).overhead_share).toBe(
      "Not shared yet: nothing to share it by",
    );
    // With no overheads at all there is nothing to share, and ₦0.00 is the answer.
    expect(share({ poolKobo: 0n }).overhead_share).toBe("₦0.00");
    expect(share({ poolKobo: null }).overhead_share).toBe("₦0.00");
  });
});

describe("the notes under the cards", () => {
  const notes = (waiting: Partial<Extract<WaitingFigure, { state: "read" }>>) =>
    renderToStaticMarkup(
      createElement(CostsOverview, {
        month: OCT,
        months: [OCT],
        trend: [],
        lines: [],
        cards: costCards([], SITES),
        site: null,
        left: null,
        waiting: {
          state: "read",
          total: 0n,
          materials: 0n,
          materialsLeftOut: 0n,
          notAtASite: 0n,
          storesHidden: false,
          ...waiting,
        },
        unbilledHref: null,
        categoryName: (id) => id,
        categoryHref: () => "/app/costs",
        say: plainSay,
      }),
    );

  it("say what To rebill leaves out, and only then (reviews L1 and L2)", () => {
    expect(notes({})).not.toContain("note-rebill");
    expect(notes({ notAtASite: 12_000_000n })).toContain("tied to a site: ₦120,000.00.");
    expect(notes({ storesHidden: true })).toContain(
      "Some materials may be missing from To rebill: your role doesn&#x27;t see Stores.",
    );
  });
});
