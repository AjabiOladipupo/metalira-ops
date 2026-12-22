/**
 * Slice 13.4: the Money overview's sum. The cards, bars, trend, table and full breakdown come from
 * the same rows and agree to the kobo (the October 2026 fixture slice 7.5 is checked against), and
 * what a role can't see, or an operations manager's small-group rule withholds, is never worked
 * out by any of them, with or without a filter.
 */
import { describe, expect, it } from "vitest";

import { formatNaira } from "@/lib/money";
import {
  NONE,
  assignDimensions,
  hiddenLabourParts,
  labourTotalParts,
  siteTotalRule,
  type Figure,
  type MarginPart,
  type Measure,
} from "@/lib/revenue/margins";
import {
  buildOverview,
  changeText,
  leftOutText,
  nameList,
  overviewSentence,
  percentOf,
  type MoneyRow,
  type Overview,
  type OverviewFilter,
} from "@/lib/revenue/overview";
import type { Say } from "@/lib/words";

import { fixtureParts } from "./fixture-parts";

const OCT = "2026-10-01";
const SEP = "2026-09-01";
const ALL: OverviewFilter = { siteId: null, clientId: null };
const NOTHING_HIDDEN: ReadonlySet<Measure> = new Set();
const say = ((text: string) => text.replaceAll(/[{}]/g, "")) as unknown as Say;
const parts = fixtureParts();
const MEASURES = ["billed", "wages", "other", "leftOver"] as const;

const build = (over: Partial<Parameters<typeof buildOverview>[0]> = {}): Overview =>
  buildOverview({
    parts,
    hidden: NOTHING_HIDDEN,
    months: [SEP, OCT],
    month: OCT,
    view: "site",
    filter: ALL,
    pay: new Map(),
    ...over,
  });
const sentence = (overview: Overview, over: Partial<Parameters<typeof overviewSentence>[0]> = {}) =>
  overviewSentence({
    overview,
    hidden: NOTHING_HIDDEN,
    siteName: null,
    clientName: null,
    nameOfSite: (id) => id,
    say,
    ...over,
  });
const sum = (rows: readonly MoneyRow[], m: (typeof MEASURES)[number]) =>
  rows.reduce((n, r) => n + (r[m].kobo ?? 0n), 0n);
const part = (p: Partial<MarginPart> & Pick<MarginPart, "measure" | "amountKobo">): MarginPart => ({
  month: OCT,
  siteId: null,
  contractId: null,
  clientId: null,
  estimate: false,
  ref: { kind: "labour_total", key: "x", bucket: "site", reason: null, partial: false } as never,
  ...p,
});

describe("one sum, everywhere", () => {
  it("adds up on the cards: billed − wages − other costs = left over", () => {
    const { total } = build();
    expect(total.leftOver.kobo).toBe(total.billed.kobo! - total.wages.kobo! - total.other.kobo!);
  });

  it.each(["site", "client", "contract"] as const)(
    "has the rows by %s add up to the cards, the trend's month and the full breakdown",
    (view) => {
      const o = build({ view });
      for (const m of MEASURES) expect(sum(o.rows, m), m).toBe(o.total[m].kobo);
      expect(o.trend.at(-1)).toEqual(o.total);
      expect(o.margins.total.trueMargin).toEqual(o.total.leftOver);
      expect(o.margins.rows.map((r) => r.trueMargin)).toEqual(o.rows.map((r) => r.leftOver));
      expect(o.margins.trend.map((r) => r.trueMargin)).toEqual(o.trend.map((r) => r.leftOver));
      const f = o.margins.total.figures;
      expect(o.total.other.kobo).toBe(f.costs.kobo! + f.materials.kobo! + f.overhead.kobo!);
    },
  );

  it("loses nothing to a filter: the filtered sites and what is left out make the whole", () => {
    const whole = build();
    const sites = ["site-a", "site-b"].map((siteId) =>
      build({ filter: { siteId, clientId: null } }),
    );
    for (const m of MEASURES) {
      const left = sites[0]!.leftOut?.[m].kobo ?? 0n;
      expect(sites.reduce((n, o) => n + o.total[m].kobo!, 0n) + left, m).toBe(whole.total[m].kobo);
    }
    // Both sites leave out the same thing, and no filter leaves out nothing.
    expect(sites[0]!.leftOut).toEqual(sites[1]!.leftOut);
    expect(whole.leftOut).toBeNull();
    // A site's own row is the page filtered to it.
    for (const o of sites) {
      expect({ ...o.total, key: "" }).toEqual({ ...o.rows[0]!, key: "" });
      expect(o.rows).toHaveLength(1);
    }
  });

  it("says in words what a filter leaves out, and only what isn't ₦0", () => {
    const row = {
      key: NONE,
      billed: { kobo: 0n, estimate: false, lines: 0 },
      wages: { kobo: 500_000n, estimate: false, lines: 1 },
      other: { kobo: null, estimate: false, lines: 1 },
      seenCosts: { kobo: 0n, estimate: false, lines: 0 },
    } as unknown as MoneyRow;
    expect(leftOutText(row, NOTHING_HIDDEN, formatNaira)).toBe(
      "wages ₦5,000.00 and other costs (not shown)",
    );
    expect(leftOutText(row, new Set<Measure>(["labour", "overhead"]), formatNaira)).toBeNull();
  });
});

describe("the sentence", () => {
  it("answers first, then names the sites losing money, the biggest loss first", () => {
    const losing = [
      part({ measure: "revenue", amountKobo: 900_000_000n, siteId: "Marina" }),
      part({ measure: "costs", amountKobo: 70_000_000n, siteId: "Yaba" }),
      part({ measure: "costs", amountKobo: 80_000_000n, siteId: "Ikeja" }),
      part({ measure: "overhead", amountKobo: 1_000_000n }),
    ];
    const o = build({ parts: losing });
    expect(sentence(o)).toBe(
      "You kept ₦7.5m in October 2026. 2 sites are losing money: Ikeja and Yaba.",
    );
    const one = build({ parts: losing, filter: { siteId: "Yaba", clientId: null } });
    expect(sentence(one, { siteName: "Yaba" })).toBe("You lost ₦700,000 at Yaba in October 2026.");
  });

  it("says Estimate while some pay isn't released", () => {
    const o = build({
      parts: [
        part({ measure: "revenue", amountKobo: 200_000_000n, siteId: "a" }),
        part({ measure: "labour", amountKobo: 100_000_000n, siteId: "a", estimate: true }),
      ],
    });
    expect(o.total.leftOver.estimate).toBe(true);
    expect(sentence(o)).toBe(
      "Estimate: you kept ₦1.0m in October 2026. Some pay isn't released yet.",
    );
  });

  it("is plain for an empty month and for a role that sees no invoices", () => {
    expect(sentence(build({ parts: [] }))).toBe(
      "Nothing billed, paid or spent in October 2026 yet.",
    );
    const hidden = new Set<Measure>(["revenue"]);
    expect(sentence(build({ hidden }), { hidden })).toContain("your role doesn't see invoices");
  });

  it("stops before overheads when only they are hidden", () => {
    const hidden = new Set<Measure>(["overhead"]);
    const o = build({ hidden });
    expect(o.total.leftOver.kobo).toBeNull();
    expect(o.total.other.kobo).toBeNull();
    expect(sentence(o, { hidden })).toContain("before overheads. Overheads aren't shown to you");
  });

  it("lists names without running on", () => {
    expect(nameList(["A"])).toBe("A");
    expect(nameList(["A", "B", "C"])).toBe("A, B and C");
    expect(nameList(["A", "B", "C", "D", "E"])).toBe("A, B, C and 2 more");
  });
});

describe("a role that sees no pay (admin)", () => {
  const hidden = new Set<Measure>(["labour"]);
  const seen = [...parts.filter((p) => p.measure !== "labour"), ...hiddenLabourParts([SEP, OCT])];

  it.each([
    ["no filter", ALL],
    ["a site", { siteId: "site-a", clientId: null }],
  ])("has no left over, bar, trend point or loss to work pay out from, with %s", (_, filter) => {
    const o = build({ parts: seen, hidden, filter });
    for (const row of [o.total, ...o.rows, ...o.trend, ...(o.leftOut ? [o.leftOut] : [])]) {
      expect(row.wages.kobo).toBeNull();
      expect(row.leftOver.kobo).toBeNull();
      expect(row.beforeOverheads.kobo).toBeNull();
    }
    expect(o.losingSites).toEqual([]);
    expect(percentOf(o.total.wages, o.total.billed)).toBeNull();
    const words = sentence(o, { hidden });
    expect(words).toContain("your role doesn't see wages");
    expect(words).not.toMatch(/kept|lost|losing/);
  });
});

describe("the operations manager's small groups (7.5's rule) under every filter", () => {
  const month = OCT;
  // Three sites of two clients: Big may be shown, Small has 2 people, Boss has one on over half.
  const rule = {
    Big: siteTotalRule([100n, 100n, 100n, 100n]),
    Small: siteTotalRule([250n, 150n]),
    Boss: siteTotalRule([900n, 50n, 50n]),
  };
  const labour = labourTotalParts(
    Object.entries(rule).map(([siteId, r]) => ({
      month,
      bucket: "site" as const,
      siteId,
      costKobo: r.costKobo,
      reason: r.reason,
      partial: false,
    })) as never,
  );
  const seen = assignDimensions(
    [
      ...labour,
      ...Object.keys(rule).map((siteId) =>
        part({ measure: "revenue", amountKobo: 5_000n, siteId }),
      ),
      part({ measure: "costs", amountKobo: 10n, siteId: "Small" }),
    ],
    {
      siteClient: new Map([
        ["Big", "c1"],
        ["Small", "c1"],
        ["Boss", "c2"],
      ]),
      contractClient: new Map(),
    },
  );
  const at = (filter: OverviewFilter, view: "site" | "client" | "contract" = "site") =>
    build({ parts: seen, months: [OCT], filter, view });
  const stopped = (row: MoneyRow) =>
    [row.wages, row.leftOver, row.beforeOverheads].every((f: Figure) => f.kobo === null);

  it("withholds Small and Boss, each of their clients and the company", () => {
    expect(rule.Small.reason).toBe("few_workers");
    expect(rule.Boss.reason).toBe("dominant");
    for (const filter of [
      ALL,
      { siteId: "Small", clientId: null },
      { siteId: "Boss", clientId: null },
      { siteId: "Small", clientId: "c1" },
      { siteId: null, clientId: "c1" },
      { siteId: null, clientId: "c2" },
    ]) {
      for (const view of ["site", "client", "contract"] as const) {
        const o = at(filter, view);
        expect(stopped(o.total), JSON.stringify(filter)).toBe(true);
        expect(o.trend.every(stopped)).toBe(true);
      }
    }
  });

  it("shows only Big, by itself, and never a total that Big could be taken from", () => {
    const big = at({ siteId: "Big", clientId: null });
    expect(big.total.wages.kobo).toBe(400n);
    expect(big.leftOut).toBeNull();
    const all = at(ALL);
    expect(all.rows.filter((r) => r.wages.kobo !== null).map((r) => r.key)).toEqual(["Big"]);
    expect(all.unknownSites).toBe(2);
    const words = sentence(all);
    expect(words).toContain("some pay isn't shown to you");
    expect(words).toContain("2 sites aren't shown.");
    expect(at(ALL, "client").rows.every(stopped)).toBe(true);
  });
});

describe("the cards' notes", () => {
  const f = (kobo: bigint | null): Figure => ({ kobo, estimate: false, lines: 1 });

  it("gives a share of what was billed, half up, or nothing", () => {
    expect(percentOf(f(213n), f(1000n))).toBe("21%");
    expect(percentOf(f(215n), f(1000n))).toBe("22%");
    expect(percentOf(f(1n), f(0n))).toBeNull();
    expect(percentOf(f(null), f(10n))).toBeNull();
    expect(percentOf(f(10n), f(null))).toBeNull();
  });

  it("says how billed moved on the month before", () => {
    const before = { key: SEP, billed: f(100_000_000n) } as MoneyRow;
    expect(changeText(f(360_000_000n), before)).toBe("Up ₦2.6m on September 2026");
    expect(changeText(f(50_000_000n), before)).toBe("Down ₦500,000 on September 2026");
    expect(changeText(f(100_000_000n), before)).toBe("Same as September 2026");
    expect(changeText(f(null), before)).toBeNull();
    expect(changeText(f(1n), { ...before, billed: f(null) })).toBeNull();
    expect(changeText(f(1n), null)).toBeNull();
  });
});
