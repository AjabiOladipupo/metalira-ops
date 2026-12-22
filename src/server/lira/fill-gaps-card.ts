import "server-only";

import { z } from "zod";

import type { ManagerRole } from "@/lib/roles";
import { formatShortDay } from "@/lib/roster";
import {
  FILL_GAPS_MAX_DAYS_AHEAD,
  FILL_GAPS_MAX_SITES,
  selectGapRows,
} from "@/lib/roster-fill-gaps";
import type { MutationContext } from "@/server/identity/mutate";
import { loadRosterSites } from "@/server/workforce/roster-data";
import {
  fillGapsDays,
  fillGapsSpec,
  loadGapContext,
  noCardReason,
  storedRows,
  type FillGapsInput,
  type FillGapsResult,
} from "@/server/workforce/roster-fill-gaps";

import type { CardConfig } from "./cards";
import { resolveRosterSite } from "./onboarding-cards";

/**
 * Lira decision 28, "Fill tomorrow's gaps" (docs/LIRA.md "What decision 28 built"): the first
 * pick card. The model names the day and, if the person did, one site; the server finds the open
 * places and the roster's suggestion for each (src/lib/roster-fill-gaps.ts), as the person, at the
 * sites they roster. The card lists every row ticked; the person unticks any; Confirm assigns the
 * ticked rows only, each checked again and run through roster.assign's own spec.
 */

type Raw = Record<string, unknown>;
type Ctx = Omit<MutationContext, "role"> & { role: ManagerRole };

const MAX_NAME = 200;

function text(raw: Raw, key: string): string {
  const value = Object.hasOwn(raw, key) ? raw[key] : undefined;
  return typeof value === "string" ? value.trim().slice(0, MAX_NAME + 1) : "";
}

/** What the model may say: the day and, when the person named one, the site. Never ids. */
export const FILL_GAPS_INPUT = z.object({
  date: z.string().optional().describe("The day to fill, YYYY-MM-DD. Leave it out for tomorrow."),
  site: z
    .string()
    .optional()
    .describe("One site by name, only when the person named one. Leave it out for every site."),
  client: z
    .string()
    .optional()
    .describe(
      "The site's client, or \"office\" for the company's own office, when two share a name.",
    ),
});

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The day and the sites, found on the server as the person, then the rows: one per open place
 * with the roster's top suggestion. A string is the refusal the person sees.
 */
export async function prepareFillGaps(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const days = await fillGapsDays(ctx);
  const date = text(raw, "date") || days.tomorrow;
  if (!DATE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    return "Say the day as a date, such as 2026-12-05.";
  }
  if (date < days.today) return "That day has passed. Lira fills today's or a coming day's gaps.";
  if (date > days.last) {
    return `Lira fills gaps up to ${FILL_GAPS_MAX_DAYS_AHEAD} days ahead. Use the rota for later days.`;
  }

  const siteName = text(raw, "site");
  const clientName = text(raw, "client");
  let siteIds: string[];
  if (siteName) {
    const site = await resolveRosterSite(ctx, siteName, clientName);
    if (typeof site === "string") return site;
    siteIds = [site.id];
  } else if (clientName) {
    return "Name the site too, or leave both out for every site whose rota you plan.";
  } else {
    const sites = await loadRosterSites(ctx.supabase, ctx.organisationId);
    siteIds = sites.filter((s) => !s.archived).map((s) => s.id);
    if (siteIds.length === 0) return "You don't plan any site's rota. Ask your operations manager.";
  }

  const context = await loadGapContext(ctx, date, siteIds);
  if (context.openSiteIds.length > FILL_GAPS_MAX_SITES) {
    return `Open shifts on ${formatShortDay(date)} are at ${context.openSiteIds.length} sites. A card covers up to ${FILL_GAPS_MAX_SITES}: name one site.`;
  }
  const selection = selectGapRows(context.state);
  const why = noCardReason(selection, context);
  if (why) return why;
  return { date, siteIds: context.openSiteIds, rows: storedRows(selection) };
}

function rosterLink(input: Raw) {
  const sites = Array.isArray(input.siteIds) ? input.siteIds : [];
  const date = typeof input.date === "string" && DATE.test(input.date) ? input.date : null;
  const site = sites.length === 1 && typeof sites[0] === "string" ? sites[0] : null;
  const params = new URLSearchParams();
  if (site && /^[0-9a-f-]{36}$/i.test(site)) params.set("site", site);
  if (date) params.set("week", date);
  const query = params.toString();
  return { href: query ? `/app/roster?${query}` : "/app/roster", label: "Open the rota" };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What the panel says after Confirm: the counts, and one row per ticked shift. */
export function fillGapsDone(result: unknown, input: Raw) {
  const r = (
    typeof result === "object" && result !== null ? result : {}
  ) as Partial<FillGapsResult>;
  const rows = Array.isArray(r.rows) ? r.rows : [];
  const assigned = typeof r.assigned === "number" ? r.assigned : 0;
  const unticked = typeof r.unticked === "number" ? r.unticked : 0;
  const parts = [
    `${assigned} of ${plural(rows.length, "ticked shift", "ticked shifts")} assigned.`,
  ];
  const notAssigned = rows.length - assigned;
  if (notAssigned > 0) parts.push(`${notAssigned} not assigned: see why below.`);
  if (unticked > 0) parts.push(`${plural(unticked, "unticked row", "unticked rows")} left open.`);
  parts.push("Nothing is published yet.");
  return {
    message: parts.join(" "),
    link: rosterLink(input),
    rows: rows.map((row) => ({
      label: row.place,
      after:
        row.outcome === "assigned"
          ? `${row.person}: assigned`
          : `${row.person}: not assigned. ${row.reason ?? ""}`.trim(),
    })),
  };
}

export const FILL_GAPS_CARDS: Readonly<Record<string, CardConfig>> = {
  "roster.fill_gaps": {
    spec: fillGapsSpec,
    title: "Fill open shifts",
    toolInput: FILL_GAPS_INPUT,
    // The day and the site (with its client) are rows on the card.
    fields: { date: null, site: null, client: null },
    refuse: {
      rows: "Lira finds the open shifts and suggestions itself. Name the day and, if you like, a site.",
      selected: "The person unticks rows on the card.",
    },
    prepare: prepareFillGaps,
    pick: { keys: (data: FillGapsInput) => data.rows.map((r) => r.key) },
    // The model gets counts only; names, shifts and reasons stay in the rows the person sees.
    forModel: (_data: unknown, shown) =>
      `${shown.summary} The person sees each shift and the suggested person on the card, and can untick rows before Confirm.`,
    toolDescription:
      "Lists each open shift on a day (tomorrow unless the person names a day) at the sites whose rota the person plans, or one named site, with the rota's top suggestion; the person unticks any row, and Confirm assigns the ticked ones only, each checked again. Nothing is published.",
    done: fillGapsDone,
    revalidate: [{ path: "/app/roster", type: "layout" }],
  },
};
