/**
 * Slice 13.4, money review M1 and M2: a month whose pay isn't all in is never written as final, in
 * the sentence, the cards, the trend, the table, the phone list or the full breakdown, and each
 * figure carries its own "Estimate" even when what is left over isn't shown.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { markText } from "@/app/app/revenue/_components/figures";
import { MoneyOverview } from "@/app/app/revenue/_components/overview";
import { formatNaira, formatNairaShort } from "@/lib/money";
import type { MarginPart, Measure } from "@/lib/revenue/margins";
import {
  buildOverview,
  leftOutText,
  overviewSentence,
  percentOf,
  type Overview,
  type OverviewFilter,
} from "@/lib/revenue/overview";
import { isProvisional, monthsWithPay, payReason, payStates } from "@/lib/revenue/pay-state";
import type { Say } from "@/lib/words";
import type { MarginNames } from "@/server/revenue/margins";

const SEP = "2026-09-01";
const OCT = "2026-10-01";
const NOV = "2026-11-01";
const ALL: OverviewFilter = { siteId: null, clientId: null };
const NONE_HIDDEN: ReadonlySet<Measure> = new Set();
const say = ((text: string) => text.replaceAll(/[{}]/g, "")) as unknown as Say;

const part = (p: Partial<MarginPart> & Pick<MarginPart, "measure" | "amountKobo">): MarginPart => ({
  month: OCT,
  siteId: "a",
  contractId: null,
  clientId: null,
  estimate: false,
  ref: { kind: "labour_total", key: "x", bucket: "site", reason: null, partial: false } as never,
  ...p,
});
const billed = part({ measure: "revenue", amountKobo: 1_200_000_000n });
const paid = part({ measure: "labour", amountKobo: 300_000_000n });

const make = (over: {
  parts: MarginPart[];
  thisMonth?: string;
  waiting?: string[] | null;
  unpriced?: number;
  hasPeople?: boolean;
  hidden?: ReadonlySet<Measure>;
  filter?: OverviewFilter;
  months?: string[];
}): Overview => {
  const months = over.months ?? [SEP, OCT];
  return buildOverview({
    parts: over.parts,
    hidden: over.hidden ?? NONE_HIDDEN,
    months,
    month: OCT,
    view: "site",
    filter: over.filter ?? ALL,
    pay: payStates({
      months,
      thisMonth: over.thisMonth ?? NOV,
      waiting: over.waiting === null ? null : new Set(over.waiting ?? []),
      unpriced: new Map([[OCT, over.unpriced ?? 0]]),
      parts: over.parts,
      toPay: over.hasPeople === false ? new Set() : new Set(months),
    }),
  });
};
const words = (overview: Overview, hidden = NONE_HIDDEN) =>
  overviewSentence({
    overview,
    hidden,
    siteName: null,
    clientName: null,
    nameOfSite: (id) => id,
    say,
  });
const names = {
  sites: new Map([["a", { name: "Marina", clientId: null, office: false }]]),
  clients: new Map(),
  contracts: new Map(),
  workers: new Map(),
} as unknown as MarginNames;
const html = (overview: Overview, hidden = NONE_HIDDEN, filtered: "site" | null = null) => {
  const doc = renderToStaticMarkup(
    <MoneyOverview
      overview={overview}
      view="site"
      names={names}
      hidden={hidden}
      filtered={filtered}
      notes={[]}
      say={say}
      noSiteHref="/app/revenue/site/none"
    />,
  );
  return doc
    .replaceAll(/<[^>]+>/g, " ")
    .replaceAll(/\s+/g, " ")
    .replaceAll("&#x27;", "'");
};

describe("a month whose pay isn't all in (M1)", () => {
  it("is final only once it is over, every day is approved and its pay is released", () => {
    const o = make({ parts: [billed, paid] });
    expect(isProvisional(o.pay!)).toBe(false);
    expect(words(o)).toBe("You kept ₦9.0m in October 2026.");
    expect(markText(o.margins.total.trueMargin)).toBe("Actual");
    expect(html(o)).not.toContain("Estimate");
  });

  it.each([
    ["the month isn't over", { thisMonth: OCT }, "The month isn't over."],
    ["the month hasn't started", { thisMonth: SEP }, "The month hasn't started."],
    ["a day is waiting", { waiting: [OCT] }, "Some days aren't approved yet."],
    ["someone is unpriced", { unpriced: 1 }, "1 person's pay couldn't be worked out."],
  ])("is an estimate everywhere while %s", (_, over, why) => {
    const o = make({ parts: [billed, paid], ...over });
    expect(words(o)).toBe(`Estimate: you kept ₦9.0m in October 2026. ${why}`);
    expect(payReason(o.pay)).toBe(why);
    // The trend's point, the row and every margin of the full breakdown.
    expect(o.trend.at(-1)!.leftOver.estimate).toBe(true);
    for (const row of [o.margins.total, ...o.margins.rows, o.margins.trend.at(-1)!]) {
      for (const f of [
        row.figures.labour,
        row.figures.overhead,
        row.labourMargin,
        row.contributionMargin,
        row.trueMargin,
      ]) {
        expect(markText(f)).toBe("Estimate");
      }
    }
    expect(html(o)).toContain("Wages so far");
  });

  it("covers a 20th to 19th cycle: October's run is released to the 19th, later days wait", () => {
    // Everything recorded for October is released pay, with no estimated line to give it away.
    const parts = [billed, paid];
    expect(parts.some((p) => p.estimate)).toBe(false);
    const o = make({ parts, waiting: [OCT] });
    expect(words(o)).toMatch(/^Estimate: you kept .+ Some days aren't approved yet\.$/);
    // Once those days are approved they come as estimated lines until the November run is released.
    const approved = make({
      parts: [...parts, part({ measure: "labour", amountKobo: 100_000_000n, estimate: true })],
    });
    expect(words(approved)).toBe(
      "Estimate: you kept ₦8.0m in October 2026. Some pay isn't released yet.",
    );
    expect(words(make({ parts }))).toBe("You kept ₦9.0m in October 2026.");
  });

  it("says there are no wages yet, never ₦0.00", () => {
    const o = make({ parts: [billed], waiting: [OCT] });
    expect(words(o)).toBe(
      "Estimate: you kept ₦12.0m in October 2026 with no wages counted yet. Some days aren't approved yet.",
    );
    const page = html(o);
    expect(page).toContain("Wages so far None yet Some days aren't approved yet");
    expect(page).toContain("wages none yet");
    // Nothing waiting, nobody unpriced, but there are people and no pay at all: still not final.
    expect(words(make({ parts: [billed] }))).toContain(
      "No pay is approved or released for it yet.",
    );
    // A company with nobody to pay has its answer.
    expect(words(make({ parts: [billed], hasPeople: false }))).toBe(
      "You kept ₦12.0m in October 2026.",
    );
  });

  it("claims nothing about waiting days to a reader who can't see them", () => {
    const o = make({ parts: [billed, paid], waiting: null });
    expect(words(o)).toBe("You kept ₦9.0m in October 2026, counting approved days only.");
    expect(markText(o.margins.total.figures.labour)).toBe("Approved days only");
    const page = html(o);
    expect(page).toContain("Your role can't see if any are still waiting for approval.");
    // A month that isn't over is an estimate for them too.
    expect(words(make({ parts: [billed, paid], waiting: null, thisMonth: OCT }))).toContain(
      "The month isn't over.",
    );
  });
});

describe("who there was to pay in a month (N1)", () => {
  const person = (id: string, startDate: string, endDate: string | null = null) => ({
    id,
    startDate,
    endDate,
  });
  const version = (version: number, excluded: boolean, effectiveFrom: string) => ({
    workerId: "a",
    version,
    excluded,
    effectiveFrom,
  });
  const months = [SEP, OCT, NOV];
  const at = (
    people: Parameters<typeof monthsWithPay>[1],
    versions: Parameters<typeof monthsWithPay>[2] = [],
  ) => [...monthsWithPay(months, people, versions)];

  it("counts only people employed in the month", () => {
    expect(at([])).toEqual([]);
    expect(at([person("a", "2026-10-31")])).toEqual([OCT, NOV]);
    expect(at([person("a", "2026-01-05", "2026-10-01")])).toEqual([SEP, OCT]);
    expect(at([person("a", "2026-12-01")])).toEqual([]);
  });

  it("leaves out people not paid through payroll here, by the cycle each day is in", () => {
    const a = [person("a", "2026-01-05")];
    expect(at(a, [version(1, true, "2026-01-20")])).toEqual([]);
    // From the cycle starting 20 October: the first 19 days of October are still paid here.
    expect(at(a, [version(1, true, "2026-10-20")])).toEqual([SEP, OCT]);
    // Paid here again from 20 October; the newest version wins.
    expect(at(a, [version(1, true, "2026-01-20"), version(2, false, "2026-10-20")])).toEqual([
      OCT,
      NOV,
    ]);
    // Someone else is still paid here.
    expect(at([...a, person("b", "2026-11-02")], [version(1, true, "2026-01-20")])).toEqual([NOV]);
  });
});

describe("each figure's own mark (M2)", () => {
  it("marks estimated wages and the amount before overheads when overheads are hidden", () => {
    const hidden = new Set<Measure>(["overhead"]);
    const o = make({ parts: [billed, { ...paid, estimate: true }], hidden });
    expect(o.total.leftOver.kobo).toBeNull();
    const page = html(o, hidden);
    expect(page).toContain("Before overheads: ₦9,000,000.00 · Estimate");
    // The table's cell, and the phone's line.
    expect(page).toContain("₦3,000,000.00 Estimate");
    expect(page).toContain("wages ₦3,000,000.00 (estimate)");
    expect(page).toContain("Billed ₦12,000,000.00 ·");
  });

  it("marks an estimated overhead share in Other costs", () => {
    const o = make({
      parts: [billed, paid, part({ measure: "overhead", amountKobo: 5_000n, estimate: true })],
    });
    const page = html(o);
    expect(page).toContain("other costs ₦50.00 (estimate)");
    expect(page).toContain("wages ₦3,000,000.00 ·");
  });
});

describe("what a filter leaves out (L4 to L6)", () => {
  const filter = { siteId: "a", clientId: null };
  const untied = (p: Partial<MarginPart> & Pick<MarginPart, "measure" | "amountKobo">) =>
    part({ siteId: null, ...p });

  it("names the costs a role sees when it doesn't see all of them", () => {
    const hidden = new Set<Measure>(["materials", "overhead"]);
    const o = make({
      parts: [billed, untied({ measure: "costs", amountKobo: 5_000_000n })],
      hidden,
      filter,
    });
    expect(leftOutText(o.leftOut!, hidden, formatNaira)).toBe(
      "costs ₦50,000.00 (only what you can see)",
    );
  });

  it("says when the wages left out are an estimate", () => {
    const o = make({
      parts: [billed, untied({ measure: "labour", amountKobo: 500_000n, estimate: true })],
      filter,
    });
    expect(leftOutText(o.leftOut!, NONE_HIDDEN, formatNaira)).toBe("wages ₦5,000.00 (estimate)");
  });

  it("says which months of the trend leave something out", () => {
    const o = make({
      parts: [billed, untied({ measure: "labour", amountKobo: 18_000_037n, month: SEP })],
      filter,
    });
    expect(o.leftOut).toBeNull();
    expect(o.trendLeftOut.map((r) => r.key)).toEqual([SEP]);
    expect(html(o, NONE_HIDDEN, "site")).toContain(
      "Some amounts aren't tied to a site, so the line leaves them out in September 2026",
    );
  });
});

describe("small amounts and shares (L2, L3)", () => {
  it("never writes a loss or profit under ₦1 as ₦0", () => {
    expect(formatNairaShort(-30n)).toBe("-₦0.30");
    expect(formatNairaShort(99n)).toBe("₦0.99");
    expect(formatNairaShort(0n)).toBe("₦0");
    expect(formatNairaShort(100n)).toBe("₦1");
  });

  it("never rounds a share to nothing or to the whole", () => {
    const f = (kobo: bigint) => ({ kobo, estimate: false, lines: 1 });
    expect(percentOf(f(4n), f(1000n))).toBe("under 1%");
    expect(percentOf(f(996n), f(1000n))).toBe("over 99%");
    expect(percentOf(f(1004n), f(1000n))).toBe("just over 100%");
    expect(percentOf(f(1000n), f(1000n))).toBe("100%");
    expect(percentOf(f(0n), f(1000n))).toBe("0%");
  });
});
