import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { formatDate } from "@/lib/dates";
import { formatLeaveRange } from "@/lib/leave/requests";
import { formatNaira, toKobo } from "@/lib/money";
import {
  broughtBackSchema,
  cyclesText,
  excludedWorkerIds,
  exclusionOn,
  leftOutDaysText,
  leftOutSchema,
  missedText,
  owedHereText,
  type BroughtBackPerson,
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
 * a run leaves out and who is back on it. Everything here reads as the signed-in person; the only amount
 * is a deduction still being recovered, shown to those writers, who read pay.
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
    .max(300, "Keep the reason to 300 characters or fewer")
    // The database refuses the same: whoever approves reads this, so nothing hidden in it.
    .refine(
      (v) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v),
      "Use letters, numbers and punctuation, with no hidden characters",
    ),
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

const cycleSchema = z.object({ start: z.iso.date(), end: z.iso.date() });

const resultSchema = z.object({
  excluded_before: z.boolean(),
  period: cycleSchema,
  approved_days: z.number().int(),
  open_days: z.number().int(),
  leave_days: z.number().int(),
  earlier_days: z.number().int(),
  /** Items the drafts they come back onto get: loan and recurring instalments, reversed items. */
  items_back: z.number().int(),
  /** Changes already written for later cycles, saying the opposite, which this one overrides. */
  cancels: z.array(z.object({ excluded: z.boolean(), from: z.iso.date() })),
  /** A deduction still being recovered from earlier pay. */
  carried_kobo: z.string(),
  /** A return only: earlier days the next run pays, cycles only a missed-worker run pays, and days
   *  worked in cycles settled outside. */
  owed_days: z.number().int().default(0),
  missed: z.array(cycleSchema.extend({ days: z.number().int() })).default([]),
  settled_days: z.number().int().default(0),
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
  const has = leftOutDaysText({
    approvedDays: r.approved_days,
    openDays: r.open_days,
    leaveDays: r.leave_days,
  });
  const owed = owedHereText(r.earlier_days);
  const carried = toKobo(r.carried_kobo);
  const cancels = r.cancels
    .map((c) =>
      c.excluded
        ? `the planned stop from ${formatDate(c.from)}`
        : `the planned return from ${formatDate(c.from)}`,
    )
    .join(" and ");
  const missed = missedText(r.missed);
  const dayCount = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
  const summary = (
    data.excluded
      ? [
          `From the pay cycle ${cycle}, ${name} isn't paid through Metalira: no payslip, no line in the bank file, and no PAYE, pension or other deductions worked out here. Every run lists them with your reason. Running loan repayments and recurring items wait until they're paid here again.`,
          has ? `In that cycle they have ${has}: pay these yourself.` : null,
          owed || null,
          carried > 0n
            ? `${formatNaira(carried)} is still to be recovered from their earlier pay. It waits too, and an overpayment more than 3 months old when they come back is written off, not recovered.`
            : null,
          cancels ? `This cancels ${cancels}.` : null,
          "If they come back later in the same tax year, the pay and PAYE from outside can't be recorded here yet, so PAYE for the year may be too low. Ask your accountant before you stop.",
        ]
      : [
          `From the pay cycle ${cycle}, ${name} is paid through Metalira again, from the next run you prepare or recalculate.`,
          missed || null,
          r.owed_days > 0
            ? `${dayCount(r.owed_days)} from earlier pay cycles they were paid here in ${r.owed_days === 1 ? "is" : "are"} still owed and ${r.owed_days === 1 ? "goes" : "go"} on that run.`
            : null,
          `Days worked in pay cycles they were paid elsewhere stay unpaid here${r.settled_days > 0 ? ` (${dayCount(r.settled_days)} approved so far)` : ""}.`,
          r.items_back > 0
            ? `${r.items_back} ${r.items_back === 1 ? "item goes" : "items go"} back onto the draft run: the next loan or recurring instalment, or an item from a reversed run. Check ${r.items_back === 1 ? "it" : "them"} there.`
            : null,
          cancels ? `This cancels ${cancels}.` : null,
          "If they were paid here, then elsewhere, in this tax year, the pay and PAYE from outside can't be recorded here yet: the run warns you, and PAYE may be too low. If all the outside pay came before their first payslip here this year, record it as their opening balance. Confirm with your accountant.",
        ]
  )
    .filter((x) => x !== null)
    .join(" ");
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
      ...(data.excluded && has ? [{ label: "Pay these yourself", after: has }] : []),
      ...(data.excluded && r.earlier_days > 0
        ? [{ label: "Still owed here", after: dayCount(r.earlier_days) }]
        : []),
      ...(!data.excluded && r.owed_days > 0
        ? [{ label: "Paid on the next run", after: dayCount(r.owed_days) }]
        : []),
      ...(!data.excluded && r.missed.length > 0
        ? [{ label: "Needs a missed-worker run", after: cyclesText(r.missed) }]
        : []),
      ...(!data.excluded && r.settled_days > 0
        ? [{ label: "Stays unpaid here", after: dayCount(r.settled_days) }]
        : []),
      ...(cancels ? [{ label: "Cancels", after: cancels }] : []),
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

/** Who is paid here again on a period's run (`public.payroll_brought_back`), by name. */
export async function loadBroughtBack(
  supabase: Client,
  organisationId: string,
  periodStart: string,
  runId: string | null,
): Promise<BroughtBackPerson[]> {
  const { data, error } = await supabase.rpc("payroll_brought_back", {
    p_organisation_id: organisationId,
    p_period_start: periodStart,
    ...(runId ? { p_run_id: runId } : {}),
  });
  if (error) throw new Error(`Could not read who is paid here again (${error.code})`);
  return broughtBackSchema.parse(data);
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
  /** The pay cycles they may stop being paid here from: the current one, 2 back and 6 ahead. */
  cycles: { start: string; end: string }[];
  /** Every pay cycle they're paid outside in, a year back to a year ahead: a return may start there. */
  outCycles: { start: string; end: string }[];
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
  // Near cycles always; further ones (the database takes a year either way) only when they're out.
  const near = [-2, -1, 0, 1, 2, 3, 4, 5, 6];
  const outAt = (start: string) => exclusionOn(versions, start)?.excluded === true;
  const wanted = Array.from({ length: 25 }, (_, i) => i - 12).filter(
    (n) => near.includes(n) || outAt(monthsFrom(cycle.start, n)),
  );
  const loaded = await Promise.all(
    wanted.map(async (n) => {
      const c =
        n === 0 ? cycle : await loadPayPeriod(supabase, organisationId, monthsFrom(cycle.start, n));
      return { n, start: c.start, end: c.end };
    }),
  );
  return {
    cycle: { start: cycle.start, end: cycle.end },
    current,
    next,
    versions,
    cycles: loaded.filter((c) => near.includes(c.n)).map(({ start, end }) => ({ start, end })),
    outCycles: loaded.filter((c) => outAt(c.start)).map(({ start, end }) => ({ start, end })),
  };
}

/** The same day of the month `n` months away (a cycle starts on day 1 to 28). */
function monthsFrom(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1 + n, d)).toISOString().slice(0, 10);
}
