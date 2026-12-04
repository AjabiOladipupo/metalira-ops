import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { addDays, firstOfNextMonth } from "@/lib/dates";
import {
  overtimeLeak,
  type LeakContract,
  type LeakSources,
  type LeakUnit,
  type OvertimeLeak,
} from "@/lib/billing/overtime-leak";
import type { UnbilledInputs } from "@/lib/billing/unbilled";
import type { ReadContext } from "@/server/capabilities/types";
import { organisationToday } from "@/server/business/contracts-data";
import { parseUnbilledInputs } from "@/server/business/invoicing/unbilled";
import { MutationError } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { allRows, allRowsFor, LiraReadError } from "./rows";

/**
 * `billing.overtime_leak` (docs/LIRA.md L2.10, decision 24): overtime paid to workers (approved
 * Work Units) that no standing invoice line bills, by site and month, with the reason and the
 * billing engine's own naira value (owner's answer 3). Owner, admin, Finance and ops manager, the
 * readers of Work Units, invoice sources and unbilled work; the database's RLS and the
 * `unbilled_inputs` role check decide again. No worker names: site and client names, minutes and
 * money only. Pricing is `src/lib/billing/overtime-leak.ts` over the engine's `priceWork`.
 */

type Client = SupabaseClient<Database>;

export const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
export const LEAK_DEFAULT_MONTHS = 3;

export const overtimeLeakInput = z.object({
  month: z
    .string()
    .regex(MONTH, "Choose a month like 2026-11")
    .optional()
    .describe("One month (2026-11). Leave out for the last 3 months up to today."),
  months: z
    .number()
    .int()
    .min(1)
    .max(6)
    .optional()
    .describe("How many months up to today (1 to 6, default 3). Ignored with month."),
});

/** The period: one named month (up to today), or the last `months` months up to today. */
export function leakPeriod(
  today: string,
  input: z.output<typeof overtimeLeakInput>,
): { from: string; to: string } {
  if (input.month) {
    if (input.month > today.slice(0, 7)) {
      throw new MutationError("invalid", "Choose this month or an earlier one.");
    }
    const from = `${input.month}-01`;
    const lastDay = addDays(firstOfNextMonth(from), -1);
    return { from, to: lastDay < today ? lastDay : today };
  }
  const months = input.months ?? LEAK_DEFAULT_MONTHS;
  const [y, m] = today.split("-").map(Number) as [number, number];
  const back = new Date(Date.UTC(y, m - 1 - (months - 1), 1));
  const from = `${back.getUTCFullYear()}-${String(back.getUTCMonth() + 1).padStart(2, "0")}-01`;
  return { from, to: today };
}

interface UnitRow {
  id: string;
  contract_id: string;
  contract_type: string;
  site_id: string;
  post_id: string | null;
  kind: string;
  unit: string;
  work_date: string;
  ot_minutes: number;
}

interface SourceRow {
  id: string;
  work_unit_id: string | null;
  invoice_id: string;
  part: string | null;
  stands: boolean;
}

export interface OvertimeLeakDeps {
  today?: (supabase: Client, organisationId: string) => Promise<string>;
  /** The billing engine's inputs (contracts, their rate cards, sites), as Unbilled reads them. */
  inputs?: (supabase: Client, organisationId: string, upTo: string) => Promise<UnbilledInputs>;
  units?: (
    supabase: Client,
    organisationId: string,
    from: string,
    to: string,
  ) => Promise<UnitRow[]>;
  posts?: (
    supabase: Client,
    organisationId: string,
    ids: string[],
  ) => Promise<{ id: string; role: string; band: string }[]>;
  sources?: (supabase: Client, organisationId: string, unitIds: string[]) => Promise<SourceRow[]>;
  postedInvoices?: (
    supabase: Client,
    organisationId: string,
    ids: string[],
  ) => Promise<Set<string>>;
}

async function loadInputs(supabase: Client, organisationId: string, upTo: string) {
  const { data, error } = await supabase.rpc("unbilled_inputs", {
    p_organisation_id: organisationId,
    p_up_to: upTo,
  });
  if (error) {
    if (error.code === "42501")
      throw new MutationError("forbidden", "Your role can't see billing.");
    throw new LiraReadError("unbilled inputs", error.code);
  }
  return parseUnbilledInputs(data);
}

function loadUnits(supabase: Client, organisationId: string, from: string, to: string) {
  return allRows<UnitRow>("work units", (after, limit) => {
    let q = supabase
      .from("work_units")
      .select("id, contract_id, contract_type, site_id, post_id, kind, unit, work_date, ot_minutes")
      .eq("organisation_id", organisationId)
      .eq("status", "approved")
      .gt("ot_minutes", 0)
      .gte("work_date", from)
      .lte("work_date", to);
    if (after) q = q.gt("id", after);
    return q.order("id").limit(limit);
  });
}

function loadPosts(supabase: Client, organisationId: string, ids: string[]) {
  return allRowsFor("posts", ids, (part, after, limit) => {
    let q = supabase
      .from("posts")
      .select("id, role, band")
      .eq("organisation_id", organisationId)
      .in("id", part);
    if (after) q = q.gt("id", after);
    return q.order("id").limit(limit);
  });
}

function loadSources(supabase: Client, organisationId: string, unitIds: string[]) {
  return allRowsFor<SourceRow>("invoice sources", unitIds, (part, after, limit) => {
    let q = supabase
      .from("invoice_line_sources")
      .select("id, work_unit_id, invoice_id, part, stands")
      .eq("organisation_id", organisationId)
      .in("work_unit_id", part);
    if (after) q = q.gt("id", after);
    return q.order("id").limit(limit);
  });
}

async function loadPosted(supabase: Client, organisationId: string, ids: string[]) {
  const rows = await allRowsFor("invoices", ids, (part, after, limit) => {
    let q = supabase
      .from("invoices")
      .select("id, lifecycle")
      .eq("organisation_id", organisationId)
      .in("id", part);
    if (after) q = q.gt("id", after);
    return q.order("id").limit(limit);
  });
  return new Set(rows.filter((r) => r.lifecycle === "posted").map((r) => r.id));
}

const UNIT_KINDS = new Set(["shift", "hour", "visit"]);
const CONTRACT_TYPES = new Set(["manned_post", "per_visit", "fixed_monthly", "per_job"]);

export async function billingOvertimeLeak(
  ctx: ReadContext,
  input: z.input<typeof overtimeLeakInput>,
  deps: OvertimeLeakDeps = {},
): Promise<OvertimeLeak & { note: string }> {
  const { supabase, organisationId } = ctx;
  const parsed = overtimeLeakInput.parse(input ?? {});
  const today = await (deps.today ?? organisationToday)(supabase, organisationId);
  const period = leakPeriod(today, parsed);
  const [inputs, units] = await Promise.all([
    (deps.inputs ?? loadInputs)(supabase, organisationId, today),
    (deps.units ?? loadUnits)(supabase, organisationId, period.from, period.to),
  ]);
  const shiftUnits = units.filter(
    (u) => UNIT_KINDS.has(u.unit) && CONTRACT_TYPES.has(u.contract_type) && u.kind !== "job",
  );
  const postIds = shiftUnits.flatMap((u) => (u.post_id ? [u.post_id] : []));
  const unitIds = shiftUnits.map((u) => u.id);
  const [posts, sources] = await Promise.all([
    (deps.posts ?? loadPosts)(supabase, organisationId, postIds),
    (deps.sources ?? loadSources)(supabase, organisationId, unitIds),
  ]);
  const lapsedInvoices = [...new Set(sources.filter((s) => !s.stands).map((s) => s.invoice_id))];
  const posted = await (deps.postedInvoices ?? loadPosted)(
    supabase,
    organisationId,
    lapsedInvoices,
  );

  const postOf = new Map(posts.map((p) => [p.id, p]));
  const contracts = new Map<string, LeakContract>();
  const contractInfo = new Map(inputs.contracts.map((c) => [c.id, c]));
  for (const c of inputs.contracts) {
    contracts.set(c.id, {
      id: c.id,
      endDate: c.endDate,
      rateCards: inputs.rateCards.filter((r) => r.contractId === c.id),
    });
  }
  const siteNames = new Map(
    inputs.contracts.flatMap((c) => c.sites.map((s) => [s.id, s.name] as const)),
  );

  const leakUnits: LeakUnit[] = shiftUnits.map((u) => {
    const post = u.post_id ? postOf.get(u.post_id) : undefined;
    const contract = contractInfo.get(u.contract_id);
    return {
      id: u.id,
      contractId: u.contract_id,
      contractType: u.contract_type as LeakUnit["contractType"],
      siteId: u.site_id,
      siteName: siteNames.get(u.site_id) ?? "Site",
      clientName: contract?.clientName ?? "Client",
      workDate: u.work_date,
      // A unit with no post has no rate key: it can't be priced (`no_ot_rate`).
      role: post?.role ?? "",
      band: post?.band ?? "",
      unit: u.unit as LeakUnit["unit"],
      otMinutes: u.ot_minutes,
    };
  });
  const sourcesOf = new Map<string, LeakSources>();
  for (const s of sources) {
    if (!s.work_unit_id) continue;
    const cur = sourcesOf.get(s.work_unit_id) ?? {
      overtimeStands: false,
      normalStands: false,
      creditedBillAgain: false,
    };
    if (s.stands && s.part === "overtime") cur.overtimeStands = true;
    if (s.stands && s.part === "normal") cur.normalStands = true;
    // A source that stopped standing on a posted invoice was credited with "bill again" (a
    // discarded draft's sources stop standing too, but that invoice isn't posted).
    if (!s.stands && posted.has(s.invoice_id)) cur.creditedBillAgain = true;
    sourcesOf.set(s.work_unit_id, cur);
  }
  const none: LeakSources = {
    overtimeStands: false,
    normalStands: false,
    creditedBillAgain: false,
  };
  const leak = overtimeLeak(leakUnits, (id) => sourcesOf.get(id) ?? none, contracts, period);
  return {
    ...leak,
    note: "Minutes are approved overtime. Values are the billing engine's own prices at the overtime rate in force on each work date; a reason with no value has no overtime rate to price it. Quote the figures; never add them up.",
  };
}
