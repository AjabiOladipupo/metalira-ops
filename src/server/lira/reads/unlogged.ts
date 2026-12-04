import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { addDays } from "@/lib/dates";
import type { LiraLink } from "@/lib/lira";
import type { ManagerRole } from "@/lib/roles";
import {
  UNLOGGED_MAX_DAYS,
  workUnlogged,
  type UnloggedContract,
  type UnloggedLine,
  type WorkUnlogged,
} from "@/lib/work-unlogged";
import type { ReadContext } from "@/server/capabilities/types";
import { loadClientNames } from "@/server/business/collections/payments-data";
import { organisationToday } from "@/server/business/contracts-data";
import type { Database } from "@/types/db";

import { distinctLinks, screen, screenFor, withViewer } from "./context";
import { allRows, allRowsFor } from "./rows";

/**
 * `work.unlogged` (docs/LIRA.md L2.10, decision 32; the owner confirmed the definition, answer 4):
 * (a) clock-in days at live per_job contracts with no recorded job for that contract and day;
 * (b) per_visit days with punches still pending after 3 days. Counts by client and site only.
 *
 * Owner, admin and ops manager: the roles that read every timesheet day of the company and the
 * recorded jobs (Work Units), so a count is never one team's only. A services company without
 * Shifts gets (a) only, as the plan says (per_visit days come from rostered visits).
 */

type Client = SupabaseClient<Database>;

export const UNLOGGED_READERS = [
  "owner",
  "super_admin",
  "admin",
  "ops_manager",
] as const satisfies readonly ManagerRole[];

export const unloggedInput = z.object({
  days: z
    .number()
    .int()
    .min(1)
    .max(UNLOGGED_MAX_DAYS)
    .optional()
    .describe("How many days back to look (1 to 90, default 30)."),
});

/** A timesheet day with the post it was on (the post's contract is read after). */
export type LoadedLine = UnloggedLine & { postId: string | null };

interface ContractRow {
  id: string;
  client_id: string;
  type: string;
  status: string;
  start_date: string;
  go_live_date: string | null;
  end_date: string | null;
  contract_sites: { site_id: string }[] | null;
}

export interface UnloggedDeps {
  today?: (supabase: Client, organisationId: string) => Promise<string>;
  contracts?: (supabase: Client, organisationId: string) => Promise<ContractRow[]>;
  names?: typeof loadClientNames;
  lines?: (
    supabase: Client,
    organisationId: string,
    siteIds: string[],
    from: string,
    to: string,
  ) => Promise<LoadedLine[]>;
  postContracts?: (
    supabase: Client,
    organisationId: string,
    postIds: string[],
  ) => Promise<Map<string, string | null>>;
  jobs?: (
    supabase: Client,
    organisationId: string,
    contractIds: string[],
    from: string,
    to: string,
  ) => Promise<Set<string>>;
  siteNames?: (
    supabase: Client,
    organisationId: string,
    siteIds: string[],
  ) => Promise<Map<string, string>>;
}

function loadContracts(supabase: Client, organisationId: string) {
  return allRows<ContractRow>("contracts", (after, limit) => {
    let q = supabase
      .from("contracts")
      .select(
        "id, client_id, type, status, start_date, go_live_date, end_date, contract_sites(site_id)",
      )
      .eq("organisation_id", organisationId)
      .in("type", ["per_job", "per_visit"])
      .in("status", ["active", "ended"]);
    if (after) q = q.gt("id", after);
    return q.order("id").limit(limit);
  });
}

/** Timesheet days at the sites, with the post they were on (the post's contract comes after). */
async function loadLines(
  supabase: Client,
  organisationId: string,
  siteIds: string[],
  from: string,
  to: string,
): Promise<LoadedLine[]> {
  const rows = await allRowsFor("timesheet days", siteIds, (part, after, limit) => {
    let q = supabase
      .from("timesheet_lines")
      .select("id, worker_id, work_date, site_id, post_id, status, in_punch_id, out_punch_id")
      .eq("organisation_id", organisationId)
      .in("site_id", part)
      .gte("work_date", from)
      .lte("work_date", to);
    if (after) q = q.gt("id", after);
    return q.order("id").limit(limit);
  });
  return rows.map((r) => ({
    workerId: r.worker_id,
    workDate: r.work_date,
    siteId: r.site_id,
    postId: r.post_id,
    postContractId: null,
    status: r.status as UnloggedLine["status"],
    punched: r.in_punch_id !== null || r.out_punch_id !== null,
    clockedIn: r.in_punch_id !== null,
  }));
}

async function loadPostContracts(supabase: Client, organisationId: string, postIds: string[]) {
  const rows = await allRowsFor("posts", postIds, (part, after, limit) => {
    let q = supabase
      .from("posts")
      .select("id, contract_id")
      .eq("organisation_id", organisationId)
      .in("id", part);
    if (after) q = q.gt("id", after);
    return q.order("id").limit(limit);
  });
  return new Map(rows.map((r) => [r.id, r.contract_id]));
}

async function loadJobDays(
  supabase: Client,
  organisationId: string,
  contractIds: string[],
  from: string,
  to: string,
) {
  const rows = await allRowsFor("recorded jobs", contractIds, (part, after, limit) => {
    let q = supabase
      .from("work_units")
      .select("id, contract_id, work_date")
      .eq("organisation_id", organisationId)
      .eq("kind", "job")
      .eq("status", "approved")
      .in("contract_id", part)
      .gte("work_date", from)
      .lte("work_date", to);
    if (after) q = q.gt("id", after);
    return q.order("id").limit(limit);
  });
  return new Set(rows.map((r) => `${r.contract_id}|${r.work_date}`));
}

async function loadSiteNames(supabase: Client, organisationId: string, siteIds: string[]) {
  const rows = await allRowsFor("sites", siteIds, (part, after, limit) => {
    let q = supabase
      .from("sites")
      .select("id, name")
      .eq("organisation_id", organisationId)
      .in("id", part);
    if (after) q = q.gt("id", after);
    return q.order("id").limit(limit);
  });
  return new Map(rows.map((r) => [r.id, r.name]));
}

export async function workUnloggedRead(
  readCtx: ReadContext,
  input: z.input<typeof unloggedInput>,
  deps: UnloggedDeps = {},
): Promise<WorkUnlogged & { links: LiraLink[] }> {
  const ctx = withViewer(readCtx);
  const { supabase, organisationId } = ctx;
  const { days } = unloggedInput.parse(input ?? {});
  const today = await (deps.today ?? organisationToday)(supabase, organisationId);
  const span = days ?? 30;
  // Exactly `span` days, today included.
  const from = addDays(today, -(span - 1));
  const [contractRows, names] = await Promise.all([
    (deps.contracts ?? loadContracts)(supabase, organisationId),
    (deps.names ?? loadClientNames)(supabase, organisationId),
  ]);
  const contracts: UnloggedContract[] = contractRows
    .filter((c) => c.go_live_date !== null && (c.type === "per_job" || c.type === "per_visit"))
    .map((c) => ({
      id: c.id,
      clientName: names.get(c.client_id) ?? "Client",
      type: c.type as UnloggedContract["type"],
      from: c.go_live_date ?? c.start_date,
      to: c.end_date,
      siteIds: (c.contract_sites ?? []).map((s) => s.site_id),
    }));
  // Per_visit days come from rostered visits: a services company without Shifts has none (the
  // plan: such a company gets (a) only).
  const checkVisits = ctx.viewer.businessType === "workforce" || ctx.viewer.modules.shifts;
  const siteIds = [
    ...new Set(
      contracts.filter((c) => c.type === "per_job" || checkVisits).flatMap((c) => c.siteIds),
    ),
  ];
  const lines = siteIds.length
    ? await (deps.lines ?? loadLines)(supabase, organisationId, siteIds, from, today)
    : [];
  const postIds = [...new Set(lines.flatMap((l) => (l.postId ? [l.postId] : [])))];
  const perJob = contracts.filter((c) => c.type === "per_job").map((c) => c.id);
  const [postContract, jobDays, siteNames] = await Promise.all([
    postIds.length
      ? (deps.postContracts ?? loadPostContracts)(supabase, organisationId, postIds)
      : Promise.resolve(new Map<string, string | null>()),
    perJob.length
      ? (deps.jobs ?? loadJobDays)(supabase, organisationId, perJob, from, today)
      : Promise.resolve(new Set<string>()),
    siteIds.length
      ? (deps.siteNames ?? loadSiteNames)(supabase, organisationId, siteIds)
      : Promise.resolve(new Map<string, string>()),
  ]);
  const withContracts: UnloggedLine[] = lines.map(({ postId, ...l }) => ({
    ...l,
    postContractId: l.postContractId ?? (postId ? (postContract.get(postId) ?? null) : null),
  }));
  const result = workUnlogged({
    today,
    days: span,
    lines: withContracts,
    contracts,
    siteName: (id) => siteNames.get(id) ?? "Site",
    jobDays,
    checkVisits,
  });
  return {
    ...result,
    links: distinctLinks([
      result.visitDaysPending > 0 ? screenFor(ctx, "timesheets.summary") : null,
      result.jobDaysNotLogged > 0
        ? screen(ctx, { href: "/app/clients", label: "Clients and contracts" })
        : null,
    ]),
  };
}
