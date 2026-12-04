import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { hasAnyPack } from "@/lib/access";
import {
  clientCreditNotes,
  clientOverdue,
  type ClientCreditNotes,
  type ClientOverdue,
} from "@/lib/billing/client-health";
import {
  contractsEndingSoon,
  ENDING_SOON_MAX_DAYS,
  type EndingContract,
} from "@/lib/contracts-ending";
import { addDays } from "@/lib/dates";
import type { LiraLink } from "@/lib/lira";
import type { Coverage } from "@/lib/roster-coverage";
import type { ManagerRole } from "@/lib/roles";
import { viewerAccess, type ReadContext } from "@/server/capabilities/types";
import { loadAgeing } from "@/server/business/collections/ageing-data";
import { listCreditNotes } from "@/server/business/collections/credit-notes-data";
import { loadClientRows } from "@/server/business/collections/payments-data";
import { listContracts, organisationToday } from "@/server/business/contracts-data";
import { MutationError } from "@/server/identity/mutate";
import { loadRosterSiteWeeks } from "@/server/workforce/roster-data";
import type { Database } from "@/types/db";

import { matchClient } from "./client-match";
import {
  distinctLinks,
  mayRead,
  registryLookup,
  screen,
  screenFor,
  withViewer,
  type CapabilityLookup,
  type CompositeContext,
} from "./context";
import { coverageVsContract } from "./coverage";
import { allRows, allRowsFor } from "./rows";

/**
 * `clients.health` (docs/LIRA.md L2.10, decision 13): one client's health card. Each part appears
 * only when the person could read its source themselves (the read's roles, its part of the app
 * and their role's areas, as L2.3's brief does), and is left out otherwise, never summarised:
 *
 * - coverage this week at the client's sites (L2.3's `coverage.vs_contract`, roster roles);
 * - disputes, both, shown separately (owner's answer 2): workers' disputed timesheet days at the
 *   client's sites in the last 30 days (company-wide timesheet readers only, so a count is never
 *   just one team's), and the client's credit notes in the last 30 days (`credit_notes.summary`'s
 *   readers);
 * - overdue amount and oldest days overdue (`ageing.summary`'s engine and readers);
 * - the next contract end (`contracts.ending_soon`).
 *
 * Site names, counts, invoice and credit-note numbers and money only: no worker names, no
 * contacts. Money from tested functions, passed through as whole-kobo text.
 */

type Client = SupabaseClient<Database>;

export const clientHealthInput = z.object({
  client: z.string().trim().min(1).max(200).describe("The client's name as the person said it."),
});

/** The window for disputes and credit notes. */
export const HEALTH_WINDOW_DAYS = 30;

/** Roles that read every timesheet day of the company (timesheet_lines RLS without a team limit). */
export const COMPANY_TIMESHEET_READERS = [
  "owner",
  "super_admin",
  "admin",
  "hr",
  "ops_manager",
] as const satisfies readonly ManagerRole[];

type Section<T> = { status: "ok"; data: T } | { status: "hidden" } | { status: "failed" };

export interface ClientHealth {
  client: string;
  today: string;
  coverage: Section<Omit<Coverage, "more">>;
  timesheetDisputes: Section<{ since: string; disputedDays: number; stillDisputed: number }>;
  creditNotes: Section<ClientCreditNotes>;
  overdue: Section<ClientOverdue>;
  contracts: Section<{ live: number; nextEnd: EndingContract | null }>;
  links: LiraLink[];
}

export interface ClientHealthDeps {
  lookup?: CapabilityLookup;
  today?: (c: CompositeContext) => Promise<string>;
  clients?: typeof loadClientRows;
  siteIds?: (supabase: Client, organisationId: string, clientId: string) => Promise<string[]>;
  weeks?: typeof loadRosterSiteWeeks;
  disputes?: (
    supabase: Client,
    organisationId: string,
    siteIds: string[],
    since: string,
  ) => Promise<{ disputedDays: number; stillDisputed: number }>;
  creditNotes?: typeof listCreditNotes;
  ageing?: typeof loadAgeing;
  contracts?: typeof listContracts;
}

async function loadSiteIds(supabase: Client, organisationId: string, clientId: string) {
  const rows = await allRows("sites", (after, limit) => {
    let q = supabase
      .from("sites")
      .select("id")
      .eq("organisation_id", organisationId)
      .eq("client_id", clientId)
      .eq("kind", "client");
    if (after) q = q.gt("id", after);
    return q.order("id").limit(limit);
  });
  return rows.map((r) => r.id);
}

/** Timesheet days disputed since `since` at the sites, and how many are still disputed. */
async function loadDisputes(
  supabase: Client,
  organisationId: string,
  siteIds: string[],
  since: string,
) {
  if (siteIds.length === 0) return { disputedDays: 0, stillDisputed: 0 };
  const decisions = await allRows("timesheet decisions", (after, limit) => {
    let q = supabase
      .from("timesheet_decisions")
      .select("id, line_id")
      .eq("organisation_id", organisationId)
      .eq("decision", "disputed")
      .gte("created_at", `${since}T00:00:00+01:00`);
    if (after) q = q.gt("id", after);
    return q.order("id").limit(limit);
  });
  const sites = new Set(siteIds);
  const lines = await allRowsFor(
    "timesheet days",
    decisions.map((d) => d.line_id),
    (part, after, limit) => {
      let q = supabase
        .from("timesheet_lines")
        .select("id, site_id, status")
        .eq("organisation_id", organisationId)
        .in("id", part);
      if (after) q = q.gt("id", after);
      return q.order("id").limit(limit);
    },
  );
  const atClient = lines.filter((l) => l.site_id !== null && sites.has(l.site_id));
  return {
    disputedDays: atClient.length,
    stillDisputed: atClient.filter((l) => l.status === "disputed").length,
  };
}

async function section<T>(
  ctx: CompositeContext,
  lookup: CapabilityLookup,
  readName: string,
  run: () => Promise<T>,
  extra: () => boolean = () => true,
): Promise<Section<T>> {
  const capability = lookup(readName);
  if (!capability || !(await mayRead(ctx, capability)) || !extra()) return { status: "hidden" };
  try {
    return { status: "ok", data: await run() };
  } catch {
    // Never log: the error may carry the read's data.
    return { status: "failed" };
  }
}

export async function clientHealth(
  readCtx: ReadContext,
  input: z.input<typeof clientHealthInput>,
  deps: ClientHealthDeps = {},
): Promise<ClientHealth> {
  const ctx = withViewer(readCtx);
  const lookup = deps.lookup ?? (await registryLookup());
  const clientsRead = lookup("clients.list");
  if (!clientsRead || !(await mayRead(ctx, clientsRead))) {
    throw new MutationError("forbidden", "Your role can't see clients.");
  }
  const { client: typed } = clientHealthInput.parse(input ?? {});
  const { supabase, organisationId } = ctx;
  const clients = await (deps.clients ?? loadClientRows)(supabase, organisationId);
  const match = matchClient(typed, clients);
  if (match.status === "none")
    throw new MutationError("invalid", `No client called ${typed} was found.`);
  if (match.status === "several") {
    throw new MutationError(
      "invalid",
      `More than one client matches ${typed}: ${match.names.join(", ")}. Which one?`,
    );
  }
  const today = await (deps.today ?? ((c) => organisationToday(c.supabase, c.organisationId)))(ctx);
  // Exactly HEALTH_WINDOW_DAYS days, today included.
  const since = addDays(today, -(HEALTH_WINDOW_DAYS - 1));
  const siteIdsOnce = (() => {
    let p: Promise<string[]> | null = null;
    return () => (p ??= (deps.siteIds ?? loadSiteIds)(supabase, organisationId, match.id));
  })();
  const access = viewerAccess(ctx.viewer);

  const [coverage, timesheetDisputes, creditNotes, overdue, contracts] = await Promise.all([
    section(ctx, lookup, "coverage.vs_contract", async () => {
      const ids = new Set(await siteIdsOnce());
      const weeks = deps.weeks ?? loadRosterSiteWeeks;
      const { weekStart, required, covered, open, sites } = await coverageVsContract(
        readCtx,
        {},
        {
          lookup,
          today: async () => today,
          weeks: async (...args) => {
            const all = await weeks(...args);
            return { ...all, sites: all.sites.filter((s) => ids.has(s.siteId)) };
          },
        },
      );
      return { weekStart, required, covered, open, sites };
    }),
    section(
      ctx,
      lookup,
      "timesheets.summary",
      async () => ({
        since,
        ...(await (deps.disputes ?? loadDisputes)(
          supabase,
          organisationId,
          await siteIdsOnce(),
          since,
        )),
      }),
      () => hasAnyPack(access, COMPANY_TIMESHEET_READERS),
    ),
    section(ctx, lookup, "credit_notes.summary", async () =>
      clientCreditNotes(
        await (deps.creditNotes ?? listCreditNotes)(supabase, organisationId, {
          clientId: match.id,
          limit: 200,
        }),
        since,
      ),
    ),
    section(ctx, lookup, "ageing.summary", async () => {
      const { ageing } = await (deps.ageing ?? loadAgeing)(supabase, organisationId, {
        today,
        clientId: match.id,
      });
      return clientOverdue(ageing, match.id);
    }),
    section(ctx, lookup, "contracts.ending_soon", async () => {
      const rows = await (deps.contracts ?? listContracts)(supabase, organisationId, {
        clientId: match.id,
      });
      const ending = contractsEndingSoon(rows, () => match.name, today, ENDING_SOON_MAX_DAYS, {
        clientId: match.id,
      });
      return {
        live: rows.filter((r) => r.clientId === match.id && r.status === "active").length,
        nextEnd: ending.contracts[0] ?? null,
      };
    }),
  ]);

  return {
    client: match.name,
    today,
    coverage,
    timesheetDisputes,
    creditNotes,
    overdue,
    contracts,
    links: distinctLinks([
      screen(ctx, { href: `/app/clients/${match.id}`, label: match.name.slice(0, 60) }),
      coverage.status === "ok" && coverage.data.open > 0 ? screenFor(ctx, "roster.summary") : null,
      timesheetDisputes.status === "ok" && timesheetDisputes.data.stillDisputed > 0
        ? screenFor(ctx, "timesheets.summary")
        : null,
      overdue.status === "ok" && overdue.data.overdueInvoices > 0
        ? screenFor(ctx, "ageing.summary")
        : null,
    ]),
  };
}
