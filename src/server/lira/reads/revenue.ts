import "server-only";

import { z } from "zod";

import { NO_RATE_YET } from "@/lib/billing/waiting-rates";
import { formatNaira } from "@/lib/money";
import { addMonths, monthLabel, type Month } from "@/lib/revenue/costs";
import {
  LABOUR_TOTAL_PARTIAL_TEXT,
  LABOUR_TOTAL_REASON_TEXT,
  NONE,
  keyOf,
  marginRow,
  summarise,
  trendMonths,
  type Figure,
  type LabourTotalReason,
  type MarginPart,
  type MarginRow,
} from "@/lib/revenue/margins";
import { APPROVED_DAYS_ONLY, markPay, payReason, type PayState } from "@/lib/revenue/pay-state";
import { viewerAccess, type ReadContext } from "@/server/capabilities/types";
import { organisationToday } from "@/server/business/contracts-data";
import { MutationError } from "@/server/identity/mutate";
import {
  loadMargins,
  loadPayStates,
  marginNotes,
  marginsSeen,
  OVERHEAD_PARTIAL_TEXT,
  type MarginNames,
  type MarginsResult,
  type MarginsSeen,
} from "@/server/revenue/margins";

import { matchClient } from "./client-match";

/**
 * Slice 7.6: Lira's business analysis (docs/PHASE_7.md "What 7.6 built"). Three reads over 7.5's
 * `loadMargins`, as the signed-in person: the sources each role reads and shows are exactly the
 * Revenue page's (`marginsSeen`), so pay is only for roles that see it, and an operations manager
 * sees labour only as a site's total of 3 or more people's released pay (the database's rule).
 *
 * A figure the role can't see is the text "Not shown", never ₦0 and never a guess, and the notes
 * say why (the page's own words). Margins are worked out here by 7.5's `marginRow`, never by the
 * model; money leaves as naira text (formatted at this edge, rule 1).
 *
 * - `revenue.margins`: one month by site, client or contract, with the month's total.
 * - `revenue.trend`: 6 months ending with a month, for the company, one site or one client.
 * - `revenue.losers`: sites and clients losing money in a month and why (labour, direct costs
 *   and materials, or the overhead share), judged on the deepest margin the role sees.
 *
 * Without a viewer nothing is seen (fail closed): every figure is "Not shown".
 */

export const NOT_SHOWN = "Not shown";
/** Rows a read returns at most; the rest are counted in `more` (the result stays short). */
export const MARGIN_ROWS = 20;
export const LOSER_ROWS = 10;

const MONTH_TEXT = /^\d{4}-(0[1-9]|1[0-2])$/;

const month = z
  .string()
  .trim()
  .regex(MONTH_TEXT, "Give the month as YYYY-MM.")
  .optional()
  .describe("The month as YYYY-MM. Leave out for this month.");

export const revenueMarginsInput = z.object({
  month,
  by: z
    .enum(["site", "client", "contract"])
    .optional()
    .describe("Rows by site (the default), client or contract."),
});

export const revenueTrendInput = z.object({
  month: month.describe("The last month of the 6, as YYYY-MM. Leave out for this month."),
  site: z.string().trim().min(1).max(120).optional().describe("One site, by its name."),
  client: z.string().trim().min(1).max(120).optional().describe("One client, by its name."),
});

export const revenueLosersInput = z.object({
  month: month.describe("The month as YYYY-MM. Leave out for last month, the last whole month."),
});

/** What the reads load: 7.5's margins as the person sees them, and the company's today. */
export interface RevenueReadDeps {
  /** How each month's pay stands (slice 13.4). Tests that replace `load` give their own, or none. */
  pay?: (
    ctx: ReadContext,
    result: MarginsResult,
    current: Month,
  ) => Promise<ReadonlyMap<Month, PayState>>;
  load?: (ctx: ReadContext, from: Month, to: Month, seen: MarginsSeen) => Promise<MarginsResult>;
  today?: (ctx: ReadContext) => Promise<string>;
}

const NOTHING_SEEN: MarginsSeen = {
  revenue: false,
  labour: "none",
  costs: false,
  materials: false,
};

function seenBy(ctx: ReadContext): MarginsSeen {
  return ctx.viewer ? marginsSeen(viewerAccess(ctx.viewer)) : NOTHING_SEEN;
}

async function thisMonth(ctx: ReadContext, deps: RevenueReadDeps): Promise<Month> {
  const today = await (deps.today ?? ((c) => organisationToday(c.supabase, c.organisationId)))(ctx);
  return `${today.slice(0, 7)}-01`;
}

function asMonth(text: string | undefined, fallback: Month, current: Month): Month {
  if (text === undefined) return fallback;
  const m = `${text}-01`;
  if (m > current) {
    throw new MutationError(
      "invalid",
      `${monthLabel(m)} hasn't started yet. Pick this month or one before it.`,
    );
  }
  return m;
}

function load(
  ctx: ReadContext,
  deps: RevenueReadDeps,
  from: Month,
  to: Month,
): Promise<MarginsResult> {
  const seen = seenBy(ctx);
  return (
    deps.load ?? ((c, f, t, s) => loadMargins(c.supabase, c.organisationId, { from: f, to: t }, s))
  )(ctx, from, to, seen);
}

async function payOf(
  ctx: ReadContext,
  deps: RevenueReadDeps,
  result: MarginsResult,
  current: Month,
): Promise<ReadonlyMap<Month, PayState>> {
  if (deps.pay) return deps.pay(ctx, result, current);
  if (deps.load || !ctx.viewer) return new Map();
  return loadPayStates(ctx.supabase, ctx.organisationId, result, viewerAccess(ctx.viewer), current);
}

// ---------------------------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------------------------

/** A figure as Lira reads it: naira, "(estimate)" for pay not yet released, or "Not shown". */
export function figureText(f: Figure): string {
  if (f.noRate) return NO_RATE_YET;
  if (f.kobo === null) return NOT_SHOWN;
  if (f.notFinal) {
    return `${formatNaira(f.kobo)} (${f.estimate ? "estimate, " : ""}not final: some days have no rate agreed yet)`;
  }
  return f.estimate ? `${formatNaira(f.kobo)} (estimate)` : formatNaira(f.kobo);
}

const NOT_BY = { site: "Not by site", client: "Not by client", contract: "Not by contract" };

/** A row's name: a site with its client (or "office"), a contract with its client. */
export function marginRowName(
  view: "site" | "client" | "contract",
  key: string,
  names: MarginNames,
): string {
  if (key === NONE) return NOT_BY[view];
  if (view === "site") {
    const site = names.sites.get(key);
    if (!site) return "Not found";
    if (site.office) return `${site.name} (office)`;
    const client = site.clientId ? names.clients.get(site.clientId) : undefined;
    return client ? `${site.name} (${client})` : site.name;
  }
  if (view === "client") return names.clients.get(key) ?? "Not found";
  const contract = names.contracts.get(key);
  if (!contract) return "Not found";
  const client = names.clients.get(contract.clientId);
  return client ? `${contract.name} (${client})` : contract.name;
}

export interface FiguresForModel {
  revenue: string;
  labour: string;
  directCosts: string;
  materials: string;
  overheadShare: string;
  labourMargin: string;
  contributionMargin: string;
  trueMargin: string;
}

export function figuresOf(row: MarginRow): FiguresForModel {
  return {
    revenue: figureText(row.figures.revenue),
    labour: figureText(row.figures.labour),
    directCosts: figureText(row.figures.costs),
    materials: figureText(row.figures.materials),
    overheadShare: figureText(row.figures.overhead),
    labourMargin: figureText(row.labourMargin),
    contributionMargin: figureText(row.contributionMargin),
    trueMargin: figureText(row.trueMargin),
  };
}

/**
 * Why an operations manager's labour for these parts is not shown (or is partial): the page's
 * own words for each site total, and (7.7 review L2) the partial note when the overhead share
 * holds office pay that leaves correction pay out. Empty for every other role.
 */
export function labourWhy(parts: readonly MarginPart[]): string[] {
  const reasons = new Set<LabourTotalReason>();
  let partial = false;
  let overheadPartial = false;
  for (const p of parts) {
    if (p.ref.kind === "overhead" && p.ref.partial) overheadPartial = true;
    if (p.ref.kind !== "labour_total") continue;
    if (p.ref.reason) reasons.add(p.ref.reason);
    if (p.ref.partial) partial = true;
  }
  const out = [...reasons].sort().map((r) => LABOUR_TOTAL_REASON_TEXT[r]);
  if (partial) out.push(LABOUR_TOTAL_PARTIAL_TEXT);
  if (overheadPartial) out.push(OVERHEAD_PARTIAL_TEXT);
  return out;
}

/** The page's notes, then which months aren't final and why (the page's own reasons, 13.4). */
function notesOf(result: MarginsResult, pay: ReadonlyMap<Month, PayState>): string[] {
  const states = [...pay.values()];
  const open = states.flatMap((s) => {
    const why = payReason(s);
    return why ? [`${monthLabel(s.month)} is an estimate. ${why}`] : [];
  });
  const unknown = states.some((s) => s.time === "ended" && s.waiting === "unknown");
  return [
    ...marginNotes(result).map((n) => n.text),
    ...open,
    ...(unknown ? [APPROVED_DAYS_ONLY] : []),
  ];
}

function byRevenue(a: MarginRow, b: MarginRow): number {
  const ka = a.figures.revenue.kobo;
  const kb = b.figures.revenue.kobo;
  if (ka === null && kb === null) return 0;
  if (ka === null) return 1;
  if (kb === null) return -1;
  return ka > kb ? -1 : ka < kb ? 1 : 0;
}

// ---------------------------------------------------------------------------------------------
// revenue.margins
// ---------------------------------------------------------------------------------------------

export async function revenueMarginsRead(
  ctx: ReadContext,
  input: z.input<typeof revenueMarginsInput>,
  deps: RevenueReadDeps = {},
) {
  const parsed = revenueMarginsInput.parse(input ?? {});
  const current = await thisMonth(ctx, deps);
  const m = asMonth(parsed.month, current, current);
  const view = parsed.by ?? "site";
  const result = await load(ctx, deps, m, m);
  const pay = await payOf(ctx, deps, result, current);
  const marked = (row: MarginRow) => markPay(row, pay.get(m));
  const monthParts = result.parts.filter((p) => p.month === m);
  const rows = summarise(monthParts, view, result.hidden).sort(byRevenue);
  const shown = rows.slice(0, MARGIN_ROWS);
  return {
    month: monthLabel(m),
    by: view,
    monthNotOver: m === current,
    total: figuresOf(marked(marginRow(m, monthParts, result.hidden))),
    rows: shown.map((row) => {
      const why = labourWhy(monthParts.filter((p) => keyOf(p, view) === row.key));
      return {
        name: marginRowName(view, row.key, result.names),
        ...figuresOf(marked(row)),
        ...(why.length > 0 ? { labourNotShownBecause: why } : {}),
      };
    }),
    more: rows.length - shown.length,
    notes: notesOf(result, pay),
  };
}

// ---------------------------------------------------------------------------------------------
// revenue.trend
// ---------------------------------------------------------------------------------------------

function pickOne(
  typed: string,
  list: readonly { id: string; name: string; label: string }[],
  what: "site" | "client",
): { id: string; label: string } {
  const match = matchClient(typed, list);
  if (match.status === "found") {
    const found = list.find((x) => x.id === match.id);
    return { id: match.id, label: found?.label ?? match.name };
  }
  if (match.status === "several") {
    const labels = list.filter((x) => match.names.includes(x.name)).map((x) => x.label);
    throw new MutationError(
      "invalid",
      `More than one ${what} matches ${typed}: ${[...new Set(labels)].slice(0, 5).join(", ")}. Which one?`,
    );
  }
  throw new MutationError("invalid", `No ${what} called ${typed} was found.`);
}

const NOT_FINAL = "Not final: some days have no rate agreed yet";

/** Changes worked out here (never by the model): last month's figure less the first month's. */
export function change(first: Figure, last: Figure): string {
  if (first.kobo === null || last.kobo === null) {
    return first.noRate || last.noRate ? NO_RATE_YET : NOT_SHOWN;
  }
  // Neither up nor down while a price is missing on either side (slice 13.7).
  if (first.notFinal || last.notFinal) return NOT_FINAL;
  const d = last.kobo - first.kobo;
  return d > 0n ? `up ${formatNaira(d)}` : d < 0n ? `down ${formatNaira(-d)}` : "no change";
}

export async function revenueTrendRead(
  ctx: ReadContext,
  input: z.input<typeof revenueTrendInput>,
  deps: RevenueReadDeps = {},
) {
  const parsed = revenueTrendInput.parse(input ?? {});
  const current = await thisMonth(ctx, deps);
  const last = asMonth(parsed.month, current, current);
  const months = trendMonths(last);
  const first = months[0] ?? last;
  const result = await load(ctx, deps, first, last);
  const pay = await payOf(ctx, deps, result, current);

  let scope = "Whole company";
  let parts = result.parts;
  let clientId: string | null = null;
  if (parsed.client) {
    const clients = [...result.names.clients].map(([id, name]) => ({ id, name, label: name }));
    const found = pickOne(parsed.client, clients, "client");
    clientId = found.id;
    scope = found.label;
  }
  if (parsed.site) {
    const sites = [...result.names.sites]
      .filter(([, s]) => clientId === null || s.clientId === clientId)
      .map(([id]) => ({
        id,
        name: result.names.sites.get(id)?.name ?? "",
        label: marginRowName("site", id, result.names),
      }));
    const found = pickOne(parsed.site, sites, "site");
    parts = parts.filter((p) => p.siteId === found.id);
    scope = found.label;
  } else if (clientId !== null) {
    parts = parts.filter((p) => p.clientId === clientId);
  }

  const rows = months.map((m) =>
    markPay(
      marginRow(
        m,
        parts.filter((p) => p.month === m),
        result.hidden,
        parsed.site !== undefined || parsed.client !== undefined,
      ),
      pay.get(m),
    ),
  );
  const firstRow = rows[0];
  const lastRow = rows[rows.length - 1];
  const why = labourWhy(parts);
  return {
    scope,
    from: monthLabel(first),
    to: monthLabel(last),
    lastMonthNotOver: last === current,
    months: rows.map((row) => ({ month: monthLabel(row.key), ...figuresOf(row) })),
    change:
      firstRow && lastRow
        ? {
            revenue: change(firstRow.figures.revenue, lastRow.figures.revenue),
            labourMargin: change(firstRow.labourMargin, lastRow.labourMargin),
            contributionMargin: change(firstRow.contributionMargin, lastRow.contributionMargin),
            trueMargin: change(firstRow.trueMargin, lastRow.trueMargin),
          }
        : null,
    ...(why.length > 0 ? { labourNotShownBecause: why } : {}),
    notes: notesOf(result, pay),
  };
}

// ---------------------------------------------------------------------------------------------
// revenue.losers
// ---------------------------------------------------------------------------------------------

type Judged =
  { status: "judged"; by: string; margin: Figure } | { status: "not_judged"; why: string };

/** The deepest margin the role sees: true margin, else contribution, else labour margin. */
export function judge(row: MarginRow): Judged {
  // Slice 13.7: no agreed price is not a loss.
  if (row.figures.revenue.noRate) return { status: "not_judged", why: NO_RATE_YET };
  if (row.figures.revenue.kobo === null) return { status: "not_judged", why: "Revenue not shown" };
  if (row.trueMargin.kobo !== null)
    return { status: "judged", by: "true margin", margin: row.trueMargin };
  if (row.contributionMargin.kobo !== null) {
    return { status: "judged", by: "contribution margin", margin: row.contributionMargin };
  }
  if (row.labourMargin.kobo !== null) {
    return { status: "judged", by: "labour margin", margin: row.labourMargin };
  }
  return { status: "not_judged", why: "Labour not shown" };
}

/**
 * Why a row loses money, in the order the margins are taken: labour above revenue, then direct
 * costs and materials, then the overhead share. Only figures the role sees are named.
 */
export function loserWhy(row: MarginRow): string[] {
  const why: string[] = [];
  const revenue = row.figures.revenue.kobo;
  if (revenue === 0n) why.push("No revenue this month");
  const labour = row.figures.labour.kobo;
  if (row.labourMargin.kobo !== null && row.labourMargin.kobo < 0n && labour !== null) {
    why.push(
      `Labour (${figureText(row.figures.labour)}) is more than revenue (${figureText(row.figures.revenue)})`,
    );
  }
  const lm = row.labourMargin.kobo;
  const cm = row.contributionMargin.kobo;
  if (cm !== null && cm < 0n && (lm === null || lm >= 0n)) {
    const parts: string[] = [];
    if ((row.figures.costs.kobo ?? 0n) !== 0n) {
      parts.push(`direct costs (${figureText(row.figures.costs)})`);
    }
    if ((row.figures.materials.kobo ?? 0n) !== 0n) {
      parts.push(`materials (${figureText(row.figures.materials)})`);
    }
    const what = parts.length > 0 ? parts.join(" and ") : "direct costs and materials";
    why.push(`${what.charAt(0).toUpperCase()}${what.slice(1)} take it below zero`);
  }
  const tm = row.trueMargin.kobo;
  if (tm !== null && tm < 0n && (cm === null || cm >= 0n)) {
    why.push(`The overhead share (${figureText(row.figures.overhead)}) takes it below zero`);
  }
  return why;
}

function losersOf(
  result: MarginsResult,
  view: "site" | "client",
  m: Month,
  pay: PayState | undefined,
) {
  const monthParts = result.parts.filter(
    (p) =>
      p.month === m &&
      // Offices earn nothing: they are never judged (their pay is overhead, shared to sites).
      !(view === "site" && p.siteId !== null && result.names.sites.get(p.siteId)?.office === true),
  );
  const rows = summarise(monthParts, view, result.hidden)
    .filter((r) => r.key !== NONE)
    .map((r) => markPay(r, pay));
  const losers: { row: MarginRow; by: string; margin: Figure }[] = [];
  const notJudged = new Map<string, string[]>();
  let judgedCount = 0;
  for (const row of rows) {
    const verdict = judge(row);
    const name = marginRowName(view, row.key, result.names);
    if (verdict.status === "not_judged") {
      const extra = labourWhy(monthParts.filter((p) => keyOf(p, view) === row.key));
      const why = extra.length > 0 ? `${verdict.why}: ${extra.join("; ")}` : verdict.why;
      notJudged.set(why, [...(notJudged.get(why) ?? []), name]);
      continue;
    }
    judgedCount += 1;
    if ((verdict.margin.kobo ?? 0n) < 0n)
      losers.push({ row, by: verdict.by, margin: verdict.margin });
  }
  losers.sort((a, b) => {
    const ka = a.margin.kobo ?? 0n;
    const kb = b.margin.kobo ?? 0n;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  const shown = losers.slice(0, LOSER_ROWS);
  return {
    judged: judgedCount,
    losingMoney: shown.map((l) => ({
      name: marginRowName(view, l.row.key, result.names),
      judgedOn: l.by,
      margin: figureText(l.margin),
      why: loserWhy(l.row),
      ...figuresOf(l.row),
    })),
    more: losers.length - shown.length,
    notJudged: [...notJudged].map(([why, names]) => ({
      why,
      count: names.length,
      names: names.slice(0, 10),
    })),
  };
}

export async function revenueLosersRead(
  ctx: ReadContext,
  input: z.input<typeof revenueLosersInput>,
  deps: RevenueReadDeps = {},
) {
  const parsed = revenueLosersInput.parse(input ?? {});
  const current = await thisMonth(ctx, deps);
  const m = asMonth(parsed.month, addMonths(current, -1), current);
  const result = await load(ctx, deps, m, m);
  const pay = await payOf(ctx, deps, result, current);
  return {
    month: monthLabel(m),
    monthNotOver: m === current,
    sites: losersOf(result, "site", m, pay.get(m)),
    clients: losersOf(result, "client", m, pay.get(m)),
    notes: notesOf(result, pay),
  };
}
