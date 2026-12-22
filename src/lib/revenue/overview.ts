import type { Kobo } from "@/lib/money";
import { formatNairaShort, roundHalfUp } from "@/lib/money";
import type { Say } from "@/lib/words";

import type { Month } from "./costs";
import { monthLabel } from "./costs";
import {
  NONE,
  marginRow,
  summarise,
  type Figure,
  type MarginPart,
  type MarginRow,
  type MarginView,
  type Measure,
} from "./margins";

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
  /** The true margin: billed − wages − other. */
  leftOver: Figure;
  /** The contribution margin: how far the sum goes when only overheads are hidden. */
  beforeOverheads: Figure;
}

function plus(...figures: Figure[]): Figure {
  const estimate = figures.some((f) => f.estimate);
  const lines = figures.reduce((n, f) => n + f.lines, 0);
  if (figures.some((f) => f.kobo === null)) return { kobo: null, estimate, lines };
  return { kobo: figures.reduce((sum, f) => sum + (f.kobo ?? 0n), 0n), estimate, lines };
}

export function moneyRow(row: MarginRow): MoneyRow {
  const { revenue, labour, costs, materials, overhead } = row.figures;
  return {
    key: row.key,
    billed: revenue,
    wages: labour,
    other: plus(costs, materials, overhead),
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
  /** What a filter leaves out for want of a site or client; null with no filter or nothing. */
  leftOut: MoneyRow | null;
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
}): Overview {
  const { hidden, months, month, view, filter } = input;
  const parts = filterParts(input.parts, filter);
  const at = (m: Month) => parts.filter((p) => p.month === m);
  const monthParts = at(month);
  const total = marginRow(month, monthParts, hidden);
  const rows = summarise(monthParts, view, hidden);
  const trend = months.map((m) => marginRow(m, at(m), hidden));
  const sites = summarise(monthParts, "site", hidden).filter((r) => r.key !== NONE);
  const left = notTied(
    input.parts.filter((p) => p.month === month),
    filter,
  );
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
    unknownSites: hidden.size > 0 ? 0 : sites.filter((r) => r.trueMargin.kobo === null).length,
    leftOut: left.length > 0 ? moneyRow(marginRow(NONE, left, hidden)) : null,
    margins: { total, rows, trend },
  };
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

/** "21%" of `whole`, half up; null when either isn't shown or nothing was billed. */
export function percentOf(part: Figure, whole: Figure): string | null {
  if (part.kobo === null || whole.kobo === null || whole.kobo <= 0n) return null;
  return `${roundHalfUp(part.kobo * 100n, whole.kobo)}%`;
}

/** "Up ₦2.6m on November 2026", or null when a month isn't shown. */
export function changeText(now: Figure, before: MoneyRow | null): string | null {
  if (now.kobo === null || !before || before.billed.kobo === null) return null;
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
  if (hidden.size === 0 && money.every((f) => f.lines === 0)) {
    return `Nothing billed, paid or spent${when} yet.`;
  }
  const result = (kobo: Kobo) =>
    kobo > 0n
      ? `kept ${formatNairaShort(kobo)}`
      : kobo < 0n
        ? `lost ${formatNairaShort(-kobo)}`
        : "broke even";
  const out: string[] = [];
  const estimate = (f: Figure) => (f.estimate ? "Estimate: you" : "You");
  if (total.leftOver.kobo !== null) {
    out.push(`${estimate(total.leftOver)} ${result(total.leftOver.kobo)}${when}.`);
    if (total.leftOver.estimate) out.push("Some pay isn't released yet.");
  } else if (total.beforeOverheads.kobo !== null) {
    out.push(
      `${estimate(total.beforeOverheads)} ${result(total.beforeOverheads.kobo)}${when} before overheads.`,
      "Overheads aren't shown to you, so what is left over isn't either.",
    );
  } else if (total.billed.kobo !== null) {
    out.push(
      `You billed ${formatNairaShort(total.billed.kobo)}${when}.`,
      `What is left over isn't shown: ${whyHidden(hidden, total)}.`,
    );
  } else {
    out.push(`What is left over${when} isn't shown: your role doesn't see invoices.`);
  }
  if (!siteName) {
    const n = overview.losingSites.length;
    if (n > 0) {
      out.push(
        `${n} ${n === 1 ? say("{site} is") : say("{sites} are")} losing money: ${nameList(overview.losingSites.map(nameOfSite))}.`,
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
  const roleHides = {
    billed: hidden.has("revenue"),
    wages: hidden.has("labour"),
    other: hidden.has("costs") || hidden.has("materials") || hidden.has("overhead"),
  };
  const bits = (
    [
      ["billed", leftOut.billed],
      ["wages", leftOut.wages],
      ["other", leftOut.other],
    ] as const
  ).flatMap(([key, f]) => {
    const label = key === "other" ? "other costs" : key;
    if (roleHides[key] || f.kobo === 0n) return [];
    return [f.kobo === null ? `${label} (not shown)` : `${label} ${format(f.kobo)}`];
  });
  return bits.length > 0 ? nameList(bits) : null;
}
