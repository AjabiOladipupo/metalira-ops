/**
 * Slice 13.7: work whose price isn't agreed yet, on the money screens and in Lira's reads. A site
 * with waiting days reads "No rate agreed yet" for what it billed and what is left over: never ₦0
 * billed, never a loss. The company's month keeps its sum and says it isn't final. Days that won't
 * be billed are ₦0 billed, which is then true.
 */
import { describe, expect, it } from "vitest";

import { figureText as screenText } from "@/app/app/revenue/_components/figures";
import {
  marginRow,
  partsFor,
  sitePnl,
  summarise,
  unpricedDaysOf,
  unpricedParts,
  type Figure,
  type MarginPart,
  type UnpricedDaysInput,
} from "@/lib/revenue/margins";
import {
  buildOverview,
  changeText,
  overviewSentence,
  percentOf,
  type MoneyRow,
} from "@/lib/revenue/overview";
import type { Say } from "@/lib/words";
import { change, figureText, judge } from "@/server/lira/reads/revenue";
import { marginNotes } from "@/server/revenue/margins";

const JAN = "2027-01-01";
const say = ((text: string) => text.replaceAll(/[{}]/g, "")) as unknown as Say;

const amount = (
  measure: MarginPart["measure"],
  siteId: string,
  kobo: bigint | null,
): MarginPart => ({
  month: JAN,
  measure,
  siteId,
  contractId: `c-${siteId}`,
  clientId: `k-${siteId}`,
  amountKobo: kobo,
  estimate: false,
  ref: {
    kind: "labour_total",
    key: `${measure}-${siteId}`,
    bucket: "site",
    reason: null,
    partial: false,
  } as never,
});
const days = (siteId: string, over: Partial<UnpricedDaysInput> = {}): UnpricedDaysInput => ({
  month: JAN,
  siteId,
  siteIds: [],
  contractId: `c-${siteId}`,
  clientId: `k-${siteId}`,
  waitingDays: 12,
  writtenOffDays: 0,
  ...over,
});

/** "paid" bills and earns; "waits" has wages and 12 days with no agreed price. */
const base = [
  amount("revenue", "paid", 80_000_000n),
  amount("labour", "paid", 50_000_000n),
  amount("labour", "waits", 20_000_000n),
];
const overviewOf = (
  parts: MarginPart[],
  filter = { siteId: null as string | null, clientId: null },
) =>
  buildOverview({
    parts,
    hidden: new Set(),
    months: [JAN],
    month: JAN,
    view: "site",
    filter,
    pay: new Map(),
  });
const words = (parts: MarginPart[], site: string | null = null) =>
  overviewSentence({
    overview: overviewOf(parts, { siteId: site, clientId: null }),
    hidden: new Set(),
    siteName: site,
    clientName: null,
    nameOfSite: (id) => id,
    say,
  });

describe("a site whose price isn't agreed", () => {
  const parts = [...base, ...unpricedParts([days("waits")])];

  it("was ₦0 billed and a loss without its days, and says no rate is agreed with them", () => {
    expect(summarise(base, "site").find((r) => r.key === "waits")!.trueMargin.kobo).toBe(
      -20_000_000n,
    );
    for (const view of ["site", "client", "contract"] as const) {
      const row = summarise(parts, view).find((r) => r.key.endsWith("waits"))!;
      expect(row.figures.labour.kobo, view).toBe(20_000_000n);
      for (const f of [
        row.figures.revenue,
        row.labourMargin,
        row.contributionMargin,
        row.trueMargin,
      ]) {
        expect(f).toMatchObject({ kobo: null, noRate: true });
        expect(screenText(f)).toBe("No rate agreed yet");
        expect(figureText(f)).toBe("No rate agreed yet");
      }
      expect(judge(row)).toEqual({ status: "not_judged", why: "No rate agreed yet" });
    }
    expect(sitePnl(parts, "waits", JAN)).toMatchObject({ revenueKobo: null, trueMarginKobo: null });
    const own = partsFor(parts, "site", "waits", JAN);
    expect(marginRow("waits", own, new Set(), true).trueMargin.noRate).toBe(true);
    // The other site is as it was.
    expect(summarise(parts, "site").find((r) => r.key === "paid")!.trueMargin.kobo).toBe(
      30_000_000n,
    );
  });

  it("is never listed as losing money, and the company's month says it isn't final", () => {
    const o = overviewOf(parts);
    expect(o.losingSites).toEqual([]);
    expect(o.unknownSites).toBe(0);
    expect(o.total.leftOver.kobo).toBe(10_000_000n);
    expect(words(parts)).toContain(
      "12 days at 1 site have no rate agreed yet, so this isn't final.",
    );
    expect(words(parts)).not.toContain("losing money");
    expect(o.total.leftOver.notFinal).toBe(true);
    // Wages above what is billed so far isn't a loss while a price is missing.
    const short = [
      amount("revenue", "paid", 10_000_000n),
      amount("labour", "waits", 20_000_000n),
      ...unpricedParts([days("waits")]),
    ];
    expect(words(short)).toContain("You are ₦100,000 short so far in January 2027");
    expect(words(short)).not.toMatch(/lost|losing/);
    expect(figureText(overviewOf(short).total.leftOver)).toBe(
      "-₦100,000.00 (not final: some days have no rate agreed yet)",
    );
    // Nothing billed at all but waiting work: no ₦0 anywhere, the total included.
    const all = overviewOf([amount("labour", "waits", 1n), ...unpricedParts([days("waits")])]);
    expect(all.total.billed).toMatchObject({ kobo: null, noRate: true });
    expect(all.trend[0]!.leftOver.noRate).toBe(true);
    expect(words([...unpricedParts([days("waits")])])).toBe(
      "No rate agreed yet for 12 days in January 2027, so what is billed and left over can't be worked out.",
    );
    const one = words(parts, "waits");
    expect(one).toContain("No rate agreed yet for 12 days at waits");
    expect(one).not.toMatch(/₦|lost/);
  });

  it("stays hidden, not waiting, for a role that doesn't see the figures", () => {
    const noInvoices = summarise(parts, "site", new Set(["revenue"])).find(
      (r) => r.key === "waits",
    )!;
    expect(noInvoices.figures.revenue.noRate).toBeUndefined();
    expect(screenText(noInvoices.figures.revenue)).toBe("Not shown");
    const noPay = summarise(parts, "site", new Set(["labour"])).find((r) => r.key === "waits")!;
    expect(screenText(noPay.figures.revenue)).toBe("No rate agreed yet");
    expect(screenText(noPay.labourMargin)).toBe("Not shown");
  });
});

describe("comparisons and shares while a price is missing", () => {
  const open = (kobo: bigint): Figure => ({ kobo, estimate: false, lines: 1, notFinal: true });
  const final = (kobo: bigint): Figure => ({ kobo, estimate: false, lines: 1 });
  const month = (billed: Figure) => ({ key: "2026-12-01", billed }) as MoneyRow;

  it("gives neither, on either side", () => {
    expect(changeText(final(5_000_000n), month(final(1_000_000n)))).toMatch(/^Up/);
    expect(changeText(open(5_000_000n), month(final(1_000_000n)))).toBeNull();
    expect(changeText(final(5_000_000n), month(open(1_000_000n)))).toBeNull();
    expect(percentOf(final(1n), final(4n))).toBe("25%");
    expect(percentOf(final(1n), open(4n))).toBeNull();
    expect(percentOf(open(1n), final(4n))).toBeNull();
    expect(change(final(1_00n), final(3_00n))).toBe("up ₦2.00");
    for (const [a, b] of [
      [open(1_00n), final(3_00n)],
      [final(1_00n), open(3_00n)],
    ] as const) {
      expect(change(a, b)).toBe("Not final: some days have no rate agreed yet");
    }
  });
});

describe("what the days count as", () => {
  it("counts a contract charged by the month once, and marks each of its sites", () => {
    const parts = unpricedParts([
      days("x", { siteId: null, siteIds: ["a", "b"], contractId: "c", waitingDays: 20 }),
    ]);
    expect(unpricedDaysOf(parts)).toEqual({ waitingDays: 20, sites: 2, writtenOffDays: 0 });
    const rows = summarise(
      [...parts, amount("labour", "a", 1n), amount("labour", "b", 1n)],
      "site",
    );
    expect(rows.every((r) => r.figures.revenue.noRate)).toBe(true);
  });

  it("counts a monthly contract's days whichever of its sites a filter leaves", () => {
    const parts = [
      amount("labour", "a", 1n),
      amount("labour", "b", 1n),
      ...unpricedParts([
        days("x", { siteId: null, siteIds: ["a", "b"], contractId: "c", waitingDays: 20 }),
      ]),
    ];
    for (const site of ["a", "b"]) {
      expect(overviewOf(parts, { siteId: site, clientId: null }).unpriced).toMatchObject({
        waitingDays: 20,
        sites: 1,
      });
      expect(words(parts, site)).toContain(`No rate agreed yet for 20 days at ${site}`);
    }
    expect(overviewOf(parts).unpriced).toMatchObject({ waitingDays: 20, sites: 2 });
  });

  it("days that won't be billed are ₦0 billed, with a note", () => {
    const parts = [
      ...base,
      ...unpricedParts([days("waits", { waitingDays: 0, writtenOffDays: 12 })]),
    ];
    const row = summarise(parts, "site").find((r) => r.key === "waits")!;
    expect(row.figures.revenue.kobo).toBe(0n);
    expect(row.trueMargin.kobo).toBe(-20_000_000n);
    const notes = marginNotes({
      seen: { revenue: true, labour: "full", costs: true, materials: true },
      parts,
      unpricedWorkers: 0,
    });
    expect(notes.map((n) => n.id)).toEqual(["written_off"]);
  });

  it("changes nothing for a company with no such work", () => {
    expect(unpricedParts([])).toEqual([]);
    expect(words(base)).not.toContain("agreed");
  });
});
