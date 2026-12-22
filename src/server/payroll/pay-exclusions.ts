import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { formatDate } from "@/lib/dates";
import { formatLeaveRange } from "@/lib/leave/requests";
import {
  excludedWorkerIds,
  exclusionOn,
  leftOutDaysText,
  leftOutSchema,
  type ExclusionVersion,
  type LeftOutPerson,
} from "@/lib/payroll/left-out";
import type { CapabilityPreview } from "@/server/capabilities/types";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import { readAllPages } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

import { loadPayPeriod } from "./inputs";
import { TAX_RECORD_WRITERS } from "./tax-records";

/**
 * People not paid through payroll (slice 12.4, docs/PHASE_12.md): "Not paid through Metalira" on a
 * person, from a pay cycle, with a reason. The owner, a super admin or HR writes it (never on
 * their own record, never through Lira); the database keeps dated versions, insert-only, and
 * refuses a start in a cycle whose run is submitted, approved or released. Payroll readers see who
 * a run leaves out. Everything here reads as the signed-in person; nothing about pay is read.
 */

type Client = SupabaseClient<Database>;
type Ctx = Pick<MutationContext, "supabase" | "organisationId">;

export const PAY_EXCLUSION_WRITERS = TAX_RECORD_WRITERS;

export const payExclusionSchema = z.object({
  workerId: z.uuid("Choose a person"),
  /** "true": not paid here from then; "false": paid here again from then. */
  excluded: z
    .union([z.boolean(), z.string()])
    .transform((v) => v === true || v === "true" || v === "on"),
  /** The first day of a pay cycle. */
  effectiveFrom: z.iso.date("Choose the pay cycle"),
  reason: z
    .string()
    .trim()
    .min(3, "Give a reason")
    .max(300, "Keep the reason to 300 characters or fewer"),
});

function fromPayExclusionDbError(error: { code: string; message: string }): never {
  if (error.code === "42501") {
    throw new MutationError(
      "forbidden",
      "Your role can't change who is paid here. The owner or HR does.",
    );
  }
  if (error.code === "MLPOW" || error.code === "MLNP0" || error.code === "MLAR1") {
    throw new MutationError("forbidden", error.message);
  }
  if (/^MLNP[1-7]$/.test(error.code) || error.code === "22023") {
    throw new MutationError("invalid", error.message);
  }
  throw new Error(`Database refused the change (${error.code})`);
}

const resultSchema = z.object({
  excluded_before: z.boolean(),
  posted: z.boolean(),
  period: z.object({ start: z.iso.date(), end: z.iso.date() }),
  approved_days: z.number().int(),
  open_days: z.number().int(),
  leave_days: z.number().int(),
  earlier_days: z.number().int(),
});

async function callSet(ctx: Ctx, data: z.output<typeof payExclusionSchema>, dryRun: boolean) {
  const { data: raw, error } = await ctx.supabase.rpc("set_worker_pay_exclusion", {
    p_organisation_id: ctx.organisationId,
    p_worker_id: data.workerId,
    p_excluded: data.excluded,
    p_effective_from: data.effectiveFrom,
    p_reason: data.reason,
    p_dry_run: dryRun,
  });
  if (error) fromPayExclusionDbError(error);
  return resultSchema.parse(raw);
}

/** The database's own checks with nothing saved, and what the change does to pay. */
export async function previewPayExclusion(
  ctx: Ctx,
  data: z.output<typeof payExclusionSchema>,
): Promise<CapabilityPreview> {
  const [r, worker] = await Promise.all([
    callSet(ctx, data, true),
    ctx.supabase
      .from("workers")
      .select("first_name, last_name")
      .eq("organisation_id", ctx.organisationId)
      .eq("id", data.workerId)
      .maybeSingle(),
  ]);
  const name = worker.data
    ? `${worker.data.first_name} ${worker.data.last_name}`.trim()
    : "This person";
  const from = formatDate(data.effectiveFrom);
  const cycle = formatLeaveRange(r.period.start, r.period.end);
  const owed = leftOutDaysText({
    approvedDays: r.approved_days,
    openDays: r.open_days,
    leaveDays: r.leave_days,
    earlierDays: r.earlier_days,
  });
  const summary = data.excluded
    ? `From the pay cycle ${cycle}, ${name} isn't paid through Metalira: no payslip, no line in the bank file, and no PAYE, pension or other deductions worked out here. Every run lists them with your reason. Running loan repayments and recurring items wait until they're paid here again.${owed ? ` In that cycle they have ${owed}: pay these yourself.` : ""}`
    : `From the pay cycle ${cycle}, ${name} is paid through Metalira again, from the next run you prepare or recalculate. Days worked while they were paid elsewhere stay unpaid here.${r.posted ? " A run from that cycle on is already approved, so they aren't on it: pay a missed salary with a missed-worker run. Unpaid daily, hourly and overtime days go on the next run." : ""} If they were paid elsewhere this tax year, record that pay in their opening balance so PAYE is right. Confirm with your accountant.`;
  return {
    summary,
    changes: [
      {
        label: "Paid through Metalira",
        before: r.excluded_before ? "No" : "Yes",
        after: data.excluded ? "No" : "Yes",
      },
      { label: "From", after: from },
      { label: "Reason", after: data.reason },
      ...(data.excluded && owed ? [{ label: "Won't be paid here", after: owed }] : []),
    ],
  };
}

export const payExclusionSpec: MutationSpec<typeof payExclusionSchema, null> = {
  area: "payroll",
  module: "payroll",
  schema: payExclusionSchema,
  roles: PAY_EXCLUSION_WRITERS,
  run: async (ctx) => {
    await callSet(ctx, ctx.data, false);
    return null;
  },
};

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** Who a period's regular run leaves out (`public.payroll_left_out`), by name. */
export async function loadLeftOut(
  supabase: Client,
  organisationId: string,
  periodStart: string,
  runId: string | null,
): Promise<LeftOutPerson[]> {
  const { data, error } = await supabase.rpc("payroll_left_out", {
    p_organisation_id: organisationId,
    p_period_start: periodStart,
    ...(runId ? { p_run_id: runId } : {}),
  });
  if (error) throw new Error(`Could not read who isn't paid here (${error.code})`);
  return leftOutSchema.parse(data);
}

/** The ids of people paid outside Metalira in the cycle starting `cycleStart`. */
export async function loadExcludedWorkerIds(
  supabase: Client,
  organisationId: string,
  cycleStart: string,
): Promise<Set<string>> {
  const { data, error } = await readAllPages(
    (after, limit) => {
      let q = supabase
        .from("worker_pay_exclusions")
        .select("id, worker_id, version, excluded, effective_from")
        .eq("organisation_id", organisationId)
        .lte("effective_from", cycleStart);
      if (after !== null) q = q.gt("id", after);
      return q.order("id", { ascending: true }).limit(limit);
    },
    (row) => row.id,
  );
  if (error) throw new Error(`Could not read who isn't paid here (${error.code})`);
  return excludedWorkerIds(
    data.map((v) => ({
      workerId: v.worker_id,
      version: v.version,
      excluded: v.excluded,
      effectiveFrom: v.effective_from,
    })),
    cycleStart,
  );
}

export interface PayExclusionVersion extends ExclusionVersion {
  id: string;
  reason: string;
  createdAt: string;
  byName: string | null;
}

export interface PayExclusionView {
  /** The current pay cycle. */
  cycle: { start: string; end: string };
  /** In force for the current cycle; null when nothing was ever said for it. */
  current: PayExclusionVersion | null;
  /** The last word on a later cycle than the current one, when it changes something. */
  next: PayExclusionVersion | null;
  /** Every version, newest first. */
  versions: PayExclusionVersion[];
  /** The pay cycles a change may start from: the current one, 2 back and 6 ahead. */
  cycles: { start: string; end: string }[];
}

/** The person page's "Paid through Metalira" section, for the roles that read payroll. */
export async function loadPayExclusionView(
  supabase: Client,
  organisationId: string,
  workerId: string,
  today: string,
): Promise<PayExclusionView> {
  const [rows, cycle] = await Promise.all([
    supabase
      .from("worker_pay_exclusions")
      .select("id, worker_id, version, excluded, effective_from, reason, created_at, created_by")
      .eq("organisation_id", organisationId)
      .eq("worker_id", workerId)
      .order("version", { ascending: false })
      .limit(200),
    loadPayPeriod(supabase, organisationId, today),
  ]);
  if (rows.error) throw new Error(`Could not read who isn't paid here (${rows.error.code})`);
  const ids = [...new Set((rows.data ?? []).map((r) => r.created_by))];
  const names = new Map<string, string>();
  if (ids.length > 0) {
    const { data } = await supabase
      .from("profiles")
      .select("user_id, full_name")
      .in("user_id", ids);
    for (const p of data ?? []) if (p.full_name) names.set(p.user_id, p.full_name);
  }
  const versions = (rows.data ?? []).map((r) => ({
    id: r.id,
    workerId: r.worker_id,
    version: r.version,
    excluded: r.excluded,
    effectiveFrom: r.effective_from,
    reason: r.reason,
    createdAt: r.created_at,
    byName: names.get(r.created_by) ?? null,
  }));
  const current = exclusionOn(versions, cycle.start);
  const last = exclusionOn(versions, "9999-12-31");
  const next =
    last && last.effectiveFrom > cycle.start && last.excluded !== (current?.excluded ?? false)
      ? last
      : null;
  const cycles = await Promise.all(
    [-2, -1, 0, 1, 2, 3, 4, 5, 6].map((n) =>
      n === 0
        ? Promise.resolve(cycle)
        : loadPayPeriod(supabase, organisationId, monthsFrom(cycle.start, n)),
    ),
  );
  return {
    cycle: { start: cycle.start, end: cycle.end },
    current,
    next,
    versions,
    cycles: cycles.map((c) => ({ start: c.start, end: c.end })),
  };
}

/** The same day of the month `n` months away (a cycle starts on day 1 to 28). */
function monthsFrom(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1 + n, d)).toISOString().slice(0, 10);
}
