import type { Kobo } from "@/lib/money";
import { formatNairaShort, roundHalfUp } from "@/lib/money";
import type { Say } from "@/lib/words";

import type { Month } from "./costs";
import { monthLabel } from "./costs";
import {
  NONE,
  marginRow,
  summarise,
  unpricedDaysOf,
  type Figure,
  type MarginPart,
  type MarginRow,
  type MarginView,
  type Measure,
} from "./margins";
import { markPay, payReason, type PayState } from "./pay-state";

/**
 * Slice 13.4: the Money overview's one sum (docs/PHASE_13.md "What 13.4 built"): billed, less
 * wages, less other costs, is what is left over. It adds nothing to slice 7.5's margins: every
 * figure is a `marginRow` of the same parts, so the cards, the two charts, the table and the full
 * breakdown agree to the kobo, and what 7.5 withholds from a role (or, for an operations manager,
 * from one site's total) is withheld here too, in every sum it feeds.
 */

export interface MoneyRow {
  key: string;
  /** Revenue. */
  billed: Figure;
  /** Loaded labour. */
  wages: Figure;
  /** Direct costs, materials and the overhead share, together. */
  other: Figure;
  /** The costs and materials in `other` that are shown, for when the rest of it isn't. */
  seenCosts: Figure;
  /** The true margin: billed − wages − other. */
  leftOver: Figure;
  /** The contribution margin: how far the sum goes when only overheads are hidden. */
  beforeOverheads: Figure;
}

function plus(...figures: Figure[]): Figure {
  // An empty source adds nothing, so it doesn't make the sum an estimate either.
  const estimate = figures.some((f) => f.estimate && f.lines > 0);
  const lines = figures.reduce((n, f) => n + f.lines, 0);
  const marks = figures.some((f) => f.approvedOnly) ? { approvedOnly: true } : {};
  if (figures.some((f) => f.kobo === null)) return { kobo: null, estimate, lines, ...marks };
  return { kobo: figures.reduce((sum, f) => sum + (f.kobo ?? 0n), 0n), estimate, lines, ...marks };
}

export function moneyRow(row: MarginRow): MoneyRow {
  const { revenue, labour, costs, materials, overhead } = row.figures;
  return {
    key: row.key,
    billed: revenue,
    wages: labour,
    other: plus(costs, materials, overhead),
    seenCosts: plus(...[costs, materials].filter((f) => f.kobo !== null)),
    leftOver: row.trueMargin,
    beforeOverheads: row.contributionMargin,
  };
}

export interface OverviewFilter {
  siteId: string | null;
  clientId: string | null;
}

const misses = (p: MarginPart, f: OverviewFilter) => ({
  site: f.siteId !== null && p.siteId !== f.siteId,
  client: f.clientId !== null && p.clientId !== f.clientId,
});

/**
 * The parts at a site, of a client, or both. It only narrows: a hidden part that matches stays
 * hidden, so a filtered sum is a sum of figures the unfiltered page already shows, or "Not shown".
 */
export function filterParts(parts: readonly MarginPart[], filter: OverviewFilter): MarginPart[] {
  return parts.filter((p) => {
    const m = misses(p, filter);
    return !m.site && !m.client;
  });
}

/**
 * What a filter leaves out only because it belongs to no site (or no client): pay with no approved
 * day behind it, a cost for a person, overhead no site took. The page says so, so the filtered
 * figures are never mistaken for the whole company's.
 */
export function notTied(parts: readonly MarginPart[], filter: OverviewFilter): MarginPart[] {
  return parts.filter((p) => {
    const m = misses(p, filter);
    if (!m.site && !m.client) return false;
    return (!m.site || p.siteId === null) && (!m.client || p.clientId === null);
  });
}

export interface Overview {
  month: Month;
  /** The chosen month as filtered. */
  total: MoneyRow;
  /** The month before, as filtered (for "Up ₦2.6m on November"). */
  previous: MoneyRow | null;
  /** The table and the bars: one row per site, client or contract. */
  rows: MoneyRow[];
  /** One row a month, oldest first. */
  trend: MoneyRow[];
  /** Sites below ₦0 this month, the biggest loss first. */
  losingSites: string[];
  /** Sites whose result is not shown although the role sees every kind of figure. */
  unknownSites: number;
  /** Slice 13.7: days with no agreed price in what is shown, their sites, and days that won't be billed. */
  unpriced: { waitingDays: number; sites: number; writtenOffDays: number };
  /** What a filter leaves out for want of a site or client; null with no filter or nothing. */
  leftOut: MoneyRow | null;
  /** The same for each month of the trend that leaves something out. */
  trendLeftOut: MoneyRow[];
  /** How the month's pay stands (pay-state.ts); undefined when the reader sees no pay. */
  pay: PayState | undefined;
  /** The same parts as 7.5's rows, for "Show full breakdown". */
  margins: { total: MarginRow; rows: MarginRow[]; trend: MarginRow[] };
}

export function buildOverview(input: {
  parts: readonly MarginPart[];
  hidden: ReadonlySet<Measure>;
  months: readonly Month[];
  month: Month;
  view: MarginView;
  filter: OverviewFilter;
  /** From `loadPayStates`: a month whose pay isn't all in has every margin marked an estimate. */
  pay: ReadonlyMap<Month, PayState>;
}): Overview {
  const { hidden, months, month, view, filter, pay } = input;
  const parts = filterParts(input.parts, filter);
  const at = (m: Month) => parts.filter((p) => p.month === m);
  const monthParts = at(month);
  const marked = (row: MarginRow, m: Month) => markPay(row, pay.get(m));
  // With a filter the total is one site's or one client's.
  const oneRow = filter.siteId !== null || filter.clientId !== null;
  const total = marked(marginRow(month, monthParts, hidden, oneRow), month);
  const rows = summarise(monthParts, view, hidden).map((r) => marked(r, month));
  const trend = months.map((m) => marked(marginRow(m, at(m), hidden, oneRow), m));
  const sites = summarise(monthParts, "site", hidden).filter((r) => r.key !== NONE);
  const left = notTied(input.parts, filter);
  const leftOutOf = (m: Month, key: string) => {
    const own = left.filter((p) => p.month === m);
    return own.length > 0 ? moneyRow(marked(marginRow(key, own, hidden), m)) : null;
  };
  const previous = trend[months.indexOf(month) - 1];
  return {
    month,
    total: moneyRow(total),
    previous: previous ? moneyRow(previous) : null,
    rows: rows.map(moneyRow),
    trend: trend.map(moneyRow),
    losingSites: sites
      .filter((r) => r.trueMargin.kobo !== null && r.trueMargin.kobo < 0n)
      .sort((a, b) => ((a.trueMargin.kobo ?? 0n) < (b.trueMargin.kobo ?? 0n) ? -1 : 1))
      .map((r) => r.key),
    unknownSites:
      hidden.size > 0
        ? 0
        : sites.filter((r) => r.trueMargin.kobo === null && !r.trueMargin.noRate).length,
    unpriced: unpricedDaysOf(monthParts),
    leftOut: leftOutOf(month, NONE),
    trendLeftOut: months.flatMap((m) => leftOutOf(m, m) ?? []),
    pay: pay.get(month),
    margins: { total, rows, trend },
  };
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

/**
 * "21%" of `whole`, half up; null when either isn't shown or nothing was billed. A share that isn't
 * nothing or the whole never rounds to it: "under 1%", "over 99%", "just over 100%".
 */
export function percentOf(part: Figure, whole: Figure): string | null {
  if (part.kobo === null || whole.kobo === null || whole.kobo <= 0n) return null;
  // Slice 13.7: a share of a sum with a price still missing would move once it is agreed.
  if (part.notFinal || whole.notFinal) return null;
  const percent = roundHalfUp(part.kobo * 100n, whole.kobo);
  if (percent === 0n && part.kobo !== 0n) return "under 1%";
  if (percent === 100n && part.kobo !== whole.kobo) {
    return part.kobo < whole.kobo ? "over 99%" : "just over 100%";
  }
  return `${percent}%`;
}

/** "Up ₦2.6m on November 2026", or null when a month isn't shown. */
export function changeText(now: Figure, before: MoneyRow | null): string | null {
  if (now.kobo === null || !before || before.billed.kobo === null) return null;
  if (now.notFinal || before.billed.notFinal) return null;
  const difference: Kobo = now.kobo - before.billed.kobo;
  const month = monthLabel(before.key);
  if (difference === 0n) return `Same as ${month}`;
  return difference > 0n
    ? `Up ${formatNairaShort(difference)} on ${month}`
    : `Down ${formatNairaShort(-difference)} on ${month}`;
}

/** "Yaba Offices", "A and B", "A, B, C and 2 more". */
export function nameList(names: readonly string[], max = 3): string {
  const more = names.length - max;
  const shown = more > 0 ? [...names.slice(0, max), `${more} more`] : [...names];
  const last = shown.pop() ?? "";
  return shown.length > 0 ? `${shown.join(", ")} and ${last}` : last;
}

/** No wages in an estimated figure: not worked out yet, so never written as ₦0.00. */
export function noWagesYet(wages: Figure): boolean {
  return wages.estimate && wages.kobo === 0n && wages.lines === 0;
}

/** Why what is left over isn't shown, in a few words. */
function whyHidden(hidden: ReadonlySet<Measure>, total: MoneyRow): string {
  if (hidden.has("labour")) return "your role doesn't see wages";
  if (total.wages.kobo === null) return "some pay isn't shown to you";
  if (hidden.has("costs")) return "your role doesn't see costs";
  return "your role doesn't see all the costs";
}

/** The page's first sentence: the answer, then the sites losing money by name. */
export function overviewSentence(input: {
  overview: Overview;
  hidden: ReadonlySet<Measure>;
  /** The chosen site's or client's name, if any. */
  siteName: string | null;
  clientName: string | null;
  nameOfSite: (id: string) => string;
  say: Say;
}): string {
  const { overview, hidden, siteName, clientName, nameOfSite, say } = input;
  const { total } = overview;
  const where = siteName ? ` at ${siteName}` : clientName ? ` from ${clientName}` : "";
  const when = `${where} in ${monthLabel(overview.month)}`;
  const money = [total.billed, total.wages, total.other];
  if (hidden.size === 0 && money.every((f) => f.lines === 0) && !total.billed.noRate) {
    return `Nothing billed, paid or spent${when} yet.`;
  }
  const result = (kobo: Kobo) =>
    kobo > 0n
      ? `kept ${formatNairaShort(kobo)}`
      : kobo < 0n
        ? overview.unpriced.waitingDays > 0
          ? `are ${formatNairaShort(-kobo)} short so far`
          : `lost ${formatNairaShort(-kobo)}`
        : "broke even";
  const out: string[] = [];
  const estimate = (f: Figure) => (f.estimate ? "Estimate: you" : "You");
  // Said with every result, so it never reads as final while pay may be missing.
  const basis = (f: Figure) =>
    noWagesYet(total.wages)
      ? " with no wages counted yet"
      : f.approvedOnly && !f.estimate
        ? ", counting approved days only"
        : "";
  const why = payReason(overview.pay) ?? "Some pay isn't released yet.";
  const { waitingDays, sites: waitingSites } = overview.unpriced;
  const days = `${waitingDays.toLocaleString("en-NG")} ${waitingDays === 1 ? "day" : "days"}`;
  if (total.billed.noRate) {
    out.push(
      `No rate agreed yet for ${days}${when}, so what is billed and left over can't be worked out.`,
    );
  } else if (total.leftOver.kobo !== null) {
    out.push(
      `${estimate(total.leftOver)} ${result(total.leftOver.kobo)}${when}${basis(total.leftOver)}.`,
    );
    if (total.leftOver.estimate) out.push(why);
  } else if (total.beforeOverheads.kobo !== null) {
    out.push(
      `${estimate(total.beforeOverheads)} ${result(total.beforeOverheads.kobo)}${when} before overheads${basis(total.beforeOverheads)}.`,
      "Overheads aren't shown to you, so what is left over isn't either.",
      ...(total.beforeOverheads.estimate ? [why] : []),
    );
  } else if (total.billed.kobo !== null) {
    out.push(
      `You billed ${formatNairaShort(total.billed.kobo)}${when}.`,
      `What is left over isn't shown: ${whyHidden(hidden, total)}.`,
    );
  } else {
    out.push(`What is left over${when} isn't shown: your role doesn't see invoices.`);
  }
  if (waitingDays > 0 && !total.billed.noRate && total.billed.kobo !== null) {
    out.push(
      `${days}${waitingSites > 0 ? ` at ${waitingSites} ${say(waitingSites === 1 ? "{site}" : "{sites}")}` : ""} ${waitingDays === 1 ? "has" : "have"} no rate agreed yet, so this isn't final.`,
    );
  }
  if (!siteName) {
    const n = overview.losingSites.length;
    if (n > 0) {
      out.push(
        `${n} ${n === 1 ? say("{site} is") : say("{sites} are")} losing money${total.leftOver.estimate ? " so far" : ""}: ${nameList(overview.losingSites.map(nameOfSite))}.`,
      );
    }
    const u = overview.unknownSites;
    if (u > 0 && total.leftOver.kobo === null && total.beforeOverheads.kobo === null) {
      out.push(`${u} ${u === 1 ? say("{site} isn't") : say("{sites} aren't")} shown.`);
    }
  }
  return out.join(" ");
}

/** "billed ₦50,000.00, wages ₦5,000.00 and other costs (not shown)", or null when nothing. */
export function leftOutText(
  leftOut: MoneyRow,
  hidden: ReadonlySet<Measure>,
  format: (kobo: Kobo) => string,
): string | null {
  // When the reader sees only part of the other costs, the line names that part.
  const partly = hidden.has("costs") || hidden.has("materials") || hidden.has("overhead");
  const bits = (
    [
      ["billed", leftOut.billed, hidden.has("revenue")],
      ["wages", leftOut.wages, hidden.has("labour")],
      ["other costs", leftOut.other, partly],
    ] as const
  ).flatMap(([label, f, roleHides]) => {
    if (roleHides || f.kobo === 0n) return [];
    if (f.kobo === null) return [`${label} (not shown)`];
    return [`${label} ${format(f.kobo)}${f.estimate ? " (estimate)" : ""}`];
  });
  if (leftOut.other.kobo === null && (leftOut.seenCosts.kobo ?? 0n) !== 0n) {
    if (!partly) bits.pop();
    bits.push(`costs ${format(leftOut.seenCosts.kobo ?? 0n)} (only what you can see)`);
  }
  return bits.length > 0 ? nameList(bits) : null;
}
