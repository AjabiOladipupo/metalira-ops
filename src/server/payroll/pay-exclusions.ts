import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { formatDate } from "@/lib/dates";
import { formatLeaveRange } from "@/lib/leave/requests";
import { formatNaira, toKobo } from "@/lib/money";
import { NTA_2025_V2, parseRuleSet } from "@/lib/payroll/rule-set";
import {
  broughtBackSchema,
  cyclesText,
  excludedWorkerIds,
  exclusionOn,
  leftOutDaysText,
  leftOutSchema,
  missedCycleSchema,
  missedText,
  owedHereText,
  type BroughtBackPerson,
  type ExclusionVersion,
  type LeftOutPerson,
  type MissedCycle,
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

/** What whoever approves reads, so nothing hidden in it; the database refuses the same. */
export const payChangeReason = z
  .string()
  .trim()
  .min(3, "Give a reason")
  .max(300, "Keep the reason to 300 characters or fewer")
  .refine(
    (v) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v),
    "Use letters, numbers and punctuation, with no hidden characters",
  );
/** Ticked: they know nobody would be left who can approve payroll. */
const noApproverKnown = z
  .string()
  .optional()
  .transform((v) => v === "on" || v === "true");

export const payExclusionSchema = z.object({
  workerId: z.uuid("Choose a person"),
  /** "true": not paid here from then; "false": paid here again from then. */
  excluded: z
    .union([z.boolean(), z.string()])
    .transform((v) => v === true || v === "true" || v === "on"),
  /** The first day of a pay cycle. */
  effectiveFrom: z.iso.date("Choose the pay cycle"),
  reason: payChangeReason,
  noApproverKnown,
});

/**
 * "Settled outside Metalira" (12.4 review): days owed here, or a returned pay cycle no run paid,
 * that the company paid itself; or undoing one of those records. Exactly one of the three.
 */
export const paySettlementSchema = z
  .object({
    workerId: z.uuid("Choose a person"),
    /** The approved run that left them out: the whole cycle was settled. */
    runId: z.union([z.uuid("Choose the pay cycle"), z.literal("")]).optional(),
    /** Owed days, separated by commas. */
    days: z
      .string()
      .max(12_000)
      .optional()
      .transform((v) => (v ? v.split(",") : []))
      .pipe(z.array(z.iso.date("Choose the days")).max(1000, "Choose 1,000 days or fewer")),
    undoes: z.union([z.uuid(), z.literal("")]).optional(),
    reason: payChangeReason,
    noApproverKnown,
  })
  .refine(
    (v) => [v.runId, v.days.length > 0, v.undoes].filter(Boolean).length === 1,
    "Choose the days, or one pay cycle",
  );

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
  if (/^MLNP[1-9A]$/.test(error.code) || error.code === "22023") {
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
  missed: z.array(missedCycleSchema),
  settled_days: z.number().int().default(0),
  no_approver: z.boolean(),
});

const NO_APPROVER =
  "I know that after this nobody can approve payroll: everyone who can has changed who it pays.";

const NO_APPROVER_TICK = {
  name: "noApproverKnown",
  label: `${NO_APPROVER} To clear it, undo this and ask someone who doesn't approve payroll to make the change.`,
};

/** An undo can't be undone, so it says who should do it instead. */
const NO_APPROVER_UNDO_TICK = {
  name: "noApproverKnown",
  label: `${NO_APPROVER} Ask someone who doesn't approve payroll to undo it instead.`,
};

async function callSet(ctx: Ctx, data: z.output<typeof payExclusionSchema>, dryRun: boolean) {
  const { data: raw, error } = await ctx.supabase.rpc("set_worker_pay_exclusion", {
    p_organisation_id: ctx.organisationId,
    p_worker_id: data.workerId,
    p_excluded: data.excluded,
    p_effective_from: data.effectiveFrom,
    p_reason: data.reason,
    p_dry_run: dryRun,
    p_no_approver_known: data.noApproverKnown,
  });
  if (error) fromPayExclusionDbError(error);
  return resultSchema.parse(raw);
}

async function nameOf(ctx: Ctx, workerId: string): Promise<string> {
  const { data } = await ctx.supabase
    .from("workers")
    .select("first_name, last_name")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", workerId)
    .maybeSingle();
  return data ? `${data.first_name} ${data.last_name}`.trim() : "This person";
}

/** How old an overpayment may be and still be taken from pay, in the rules in force then. */
async function overpaymentMonths(ctx: Ctx, on: string): Promise<number | null> {
  const { data, error } = await ctx.supabase
    .from("tax_rule_sets")
    .select("name, rules, policy")
    .eq("organisation_id", ctx.organisationId)
    .lte("effective_from", on)
    .order("effective_from", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not read the payroll rules (${error.code})`);
  const set = data ? parseRuleSet(data.name, data.rules, data.policy) : NTA_2025_V2;
  return set.rules.adviser?.clawback.maxAgeMonths ?? null;
}

/** The database's own checks with nothing saved, and what the change does to pay. */
export async function previewPayExclusion(
  ctx: Ctx,
  data: z.output<typeof payExclusionSchema>,
): Promise<CapabilityPreview> {
  const [r, name, months] = await Promise.all([
    callSet(ctx, data, true),
    nameOf(ctx, data.workerId),
    overpaymentMonths(ctx, data.effectiveFrom),
  ]);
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
            ? `${formatNaira(carried)} is still to be recovered from their earlier pay. It waits too${months === null ? "" : `, and an overpayment more than ${months} ${months === 1 ? "month" : "months"} old when they come back is written off, not recovered`}.`
            : null,
          missed || null,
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
      ...(r.missed.length > 0
        ? [{ label: "Still to pay or settle", after: cyclesText(r.missed) }]
        : []),
      ...(!data.excluded && r.settled_days > 0
        ? [{ label: "Stays unpaid here", after: dayCount(r.settled_days) }]
        : []),
      ...(cancels ? [{ label: "Cancels", after: cancels }] : []),
    ],
    ...(r.no_approver ? { mustTick: NO_APPROVER_TICK } : {}),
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

async function callSettle(ctx: Ctx, data: z.output<typeof paySettlementSchema>, dryRun: boolean) {
  const { data: raw, error } = await ctx.supabase.rpc("settle_worker_pay", {
    p_organisation_id: ctx.organisationId,
    p_worker_id: data.workerId,
    p_reason: data.reason,
    ...(data.runId ? { p_run_id: data.runId } : {}),
    ...(data.days.length > 0 ? { p_days: data.days } : {}),
    ...(data.undoes ? { p_undoes: data.undoes } : {}),
    p_dry_run: dryRun,
    p_no_approver_known: data.noApproverKnown,
  });
  if (error) fromPayExclusionDbError(error);
  return settleResultSchema.parse(raw);
}

const settleResultSchema = z.object({
  start: z.iso.date().nullable(),
  end: z.iso.date().nullable(),
  days: z.number().int().nullable(),
  no_approver: z.boolean(),
});

/** The database's own checks with nothing saved, and what the record changes. */
export async function previewPaySettlement(
  ctx: Ctx,
  data: z.output<typeof paySettlementSchema>,
): Promise<CapabilityPreview> {
  const [r, name] = await Promise.all([callSettle(ctx, data, true), nameOf(ctx, data.workerId)]);
  const what =
    r.start && r.end
      ? `the pay cycle ${formatLeaveRange(r.start, r.end)}`
      : `${r.days ?? 0} ${r.days === 1 ? "day" : "days"} owed here`;
  return {
    summary: data.undoes
      ? `Undoes the record: what it settled is owed or waiting here again for ${name}, and runs pay or list it as before. Whoever approves the next run sees this with your reason.`
      : `Records that ${what} ${r.start ? "was" : r.days === 1 ? "was" : "were"} settled outside Metalira for ${name}. No run here pays ${r.start || r.days === 1 ? "it" : "them"} after this, and the reminders stop. Whoever approves the next run sees this with your reason. A mistake can be undone.`,
    changes: [
      ...(data.undoes ? [] : [{ label: "Settled outside", after: what }]),
      ...(data.days.length > 0
        ? [
            {
              label: "Days",
              after:
                data.days.slice(0, 10).map(formatDate).join(", ") +
                (data.days.length > 10 ? ` and ${data.days.length - 10} more` : ""),
            },
          ]
        : []),
      { label: "Reason", after: data.reason },
    ],
    ...(r.no_approver ? { mustTick: data.undoes ? NO_APPROVER_UNDO_TICK : NO_APPROVER_TICK } : {}),
  };
}

export const paySettlementSpec: MutationSpec<typeof paySettlementSchema, null> = {
  area: "payroll",
  module: "payroll",
  schema: paySettlementSchema,
  roles: PAY_EXCLUSION_WRITERS,
  run: async (ctx) => {
    await callSettle(ctx, ctx.data, false);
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

/**
 * Those a missed-worker or final-pay run pays for a cycle the approved run left them out of, or whose
 * pay was marked settled outside and then not.
 */
export async function loadPaidOutside(
  supabase: Client,
  organisationId: string,
  periodStart: string,
  runId: string,
): Promise<BroughtBackPerson[]> {
  const people = await loadBroughtBack(supabase, organisationId, periodStart, runId);
  return people.filter((p) => p.outside !== null || p.settled.length > 0);
}

/** What Lira's model reads: the names stay on the payroll screens. */
export const SETTLED_FOR_MODEL =
  "Someone on this run has pay marked as settled outside Metalira. Open Payroll to see who.";

const settledPeopleSchema = z.array(
  z.object({
    worker_id: z.string(),
    name: z.string(),
    staff_id: z.string().nullable(),
    due: z.boolean(),
  }),
);

/**
 * Refuses, by name, a run that would pay someone a cycle that is marked as settled outside Metalira,
 * or has a day that is, before anything is saved (the database refuses it too, MLNP9), with what to
 * do whether or not they were paid. `workerIds`: who the run pays; null, whoever a regular run of
 * the cycle would take. Only for the people who prepare pay, who see every name.
 */
export async function refuseSettledCycle(
  supabase: Client,
  organisationId: string,
  cycle: { start: string; end: string },
  workerIds: readonly string[] | null,
  kind: "regular" | "off_cycle",
): Promise<void> {
  const { data, error } = await supabase.rpc("pay_settled_people", {
    p_organisation_id: organisationId,
    p_start: cycle.start,
    p_end: cycle.end,
  });
  if (error) throw new Error(`Could not read what was settled outside (${error.code})`);
  const chosen = workerIds === null ? null : new Set(workerIds);
  const people = settledPeopleSchema
    .parse(data)
    .filter((p) => (chosen ? chosen.has(p.worker_id) : p.due));
  if (people.length === 0) return;
  const names = people.slice(0, 5).map((p) => (p.staff_id ? `${p.name} (${p.staff_id})` : p.name));
  if (people.length > 5) names.push(`${people.length - 5} more`);
  const one = people.length === 1;
  throw new MutationError(
    "invalid",
    `${names.join(", ")} ${one ? "has" : "have"} the pay cycle ${formatLeaveRange(cycle.start, cycle.end)}, or days in it, marked as settled outside Metalira. Paying ${one ? "them" : "any of them"} here for it could pay twice. ${
      kind === "regular"
        ? 'If they were paid outside, choose "Stop paying them here" from this cycle on their page, then "Pay them here again" from the next one if they\'re paid here after it.'
        : "If they were paid outside, leave them off this run."
    } Anything else they're owed for it goes on a one-off payment, in a cycle they're paid here in. If they weren't paid outside, undo the settled record on their page.`,
    {},
    { forModel: SETTLED_FOR_MODEL },
  );
}

/**
 * On reversing a run: whose pay was marked as settled outside, in case it was this run that paid
 * it (a one-off payment). Nothing links the two, so a person has to look.
 */
export async function settledReversalText(
  supabase: Client,
  organisationId: string,
  runId: string,
): Promise<string> {
  const slips = await supabase
    .from("payslips")
    .select("worker_id, workers(first_name, last_name)")
    .eq("organisation_id", organisationId)
    .eq("run_id", runId)
    .limit(1000);
  if (slips.error) throw new Error(`Could not read the run's people (${slips.error.code})`);
  const { data, error } = await supabase
    .from("worker_pay_settlements")
    .select("id, worker_id, undoes")
    .eq("organisation_id", organisationId)
    .order("created_at", { ascending: false })
    .limit(1000);
  if (error) throw new Error(`Could not read what was settled outside (${error.code})`);
  const undone = new Set(data.map((t) => t.undoes));
  const standing = new Set(
    data.filter((t) => t.undoes === null && !undone.has(t.id)).map((t) => t.worker_id),
  );
  const names = slips.data
    .filter((s) => standing.has(s.worker_id))
    .map((s) => `${s.workers?.first_name ?? ""} ${s.workers?.last_name ?? ""}`.trim());
  // Past 1,000 rows of either the list may be short, and it says so.
  const more = slips.data.length === 1000 || data.length === 1000;
  const check = more
    ? " This list may be short: check people's pages for pay marked as settled outside too."
    : "";
  if (names.length === 0) return check;
  const shown =
    names.slice(0, 5).join(", ") + (names.length > 5 ? ` and ${names.length - 5} more` : "");
  return ` ${shown} ${names.length === 1 ? "has" : "have"} pay marked as settled outside. If this run is what paid it, undo that record on their page after the reversal, or it's never listed as owed again.${check}`;
}

/** Every version of "not paid through payroll" that starts on `until` or before. */
export async function loadExclusionVersions(
  supabase: Client,
  organisationId: string,
  until: string,
): Promise<ExclusionVersion[]> {
  const { data, error } = await readAllPages(
    (after, limit) => {
      let q = supabase
        .from("worker_pay_exclusions")
        .select("id, worker_id, version, excluded, effective_from")
        .eq("organisation_id", organisationId)
        .lte("effective_from", until);
      if (after !== null) q = q.gt("id", after);
      return q.order("id", { ascending: true }).limit(limit);
    },
    (row) => row.id,
  );
  if (error) throw new Error(`Could not read who isn't paid here (${error.code})`);
  return data.map((v) => ({
    workerId: v.worker_id,
    version: v.version,
    excluded: v.excluded,
    effectiveFrom: v.effective_from,
  }));
}

/** The ids of people paid outside Metalira in the cycle starting `cycleStart`. */
export async function loadExcludedWorkerIds(
  supabase: Client,
  organisationId: string,
  cycleStart: string,
): Promise<Set<string>> {
  return excludedWorkerIds(
    await loadExclusionVersions(supabase, organisationId, cycleStart),
    cycleStart,
  );
}

export interface PayExclusionVersion extends ExclusionVersion {
  id: string;
  reason: string;
  createdAt: string;
  byName: string | null;
}

/** "Settled outside", or undoing one, newest first. */
export interface PaySettlement {
  id: string;
  /** "3 owed days: 1 Nov 2026, ..." or the pay cycle; null for an undo. */
  what: string | null;
  /** The record this one undoes. */
  undoes: string | null;
  undone: boolean;
  reason: string;
  createdAt: string;
  byName: string | null;
}

export interface PayExclusionView {
  /** Returned cycles no run paid, and days owed here from cycles they were paid here in. */
  missed: (MissedCycle & { runId: string })[];
  owed: string[];
  settlements: PaySettlement[];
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

const openSchema = z.object({
  missed: z.array(missedCycleSchema),
  owed: z.array(z.iso.date()),
  left_out: z.array(cycleSchema),
});

/** The person page's "Paid through Metalira" section, for the roles that read payroll. */
export async function loadPayExclusionView(
  supabase: Client,
  organisationId: string,
  workerId: string,
  today: string,
): Promise<PayExclusionView> {
  const [rows, cycle, open, settled] = await Promise.all([
    supabase
      .from("worker_pay_exclusions")
      .select("id, worker_id, version, excluded, effective_from, reason, created_at, created_by")
      .eq("organisation_id", organisationId)
      .eq("worker_id", workerId)
      .order("version", { ascending: false })
      .limit(200),
    loadPayPeriod(supabase, organisationId, today),
    supabase.rpc("worker_pay_open", { p_organisation_id: organisationId, p_worker_id: workerId }),
    supabase
      .from("worker_pay_settlements")
      .select(
        "id, days, undoes, reason, created_at, created_by, payroll_runs(period_start, period_end)",
      )
      .eq("organisation_id", organisationId)
      .eq("worker_id", workerId)
      .order("created_at", { ascending: false })
      .limit(200),
  ]);
  if (rows.error) throw new Error(`Could not read who isn't paid here (${rows.error.code})`);
  if (open.error) throw new Error(`Could not read what is owed here (${open.error.code})`);
  if (settled.error) {
    throw new Error(`Could not read what was settled outside (${settled.error.code})`);
  }
  const stillOpen = openSchema.parse(open.data);
  const undone = new Set(settled.data.map((t) => t.undoes));
  const ids = [...new Set([...(rows.data ?? []), ...settled.data].map((r) => r.created_by))];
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
  // Cycles approved runs left them out of always count, however old and whatever the calendar now.
  const outCycles = new Map(
    [...stillOpen.left_out, ...loaded.filter((c) => outAt(c.start))].map((c) => [c.start, c.end]),
  );
  return {
    missed: stillOpen.missed,
    owed: stillOpen.owed,
    settlements: settled.data.map((t) => ({
      id: t.id,
      what: t.payroll_runs
        ? `the pay cycle ${formatLeaveRange(t.payroll_runs.period_start, t.payroll_runs.period_end)}`
        : t.days
          ? `${t.days.length} owed ${t.days.length === 1 ? "day" : "days"}: ${t.days.map(formatDate).join(", ")}`
          : null,
      undoes: t.undoes,
      undone: undone.has(t.id),
      reason: t.reason,
      createdAt: t.created_at,
      byName: names.get(t.created_by) ?? null,
    })),
    cycle: { start: cycle.start, end: cycle.end },
    current,
    next,
    versions,
    cycles: loaded.filter((c) => near.includes(c.n)).map(({ start, end }) => ({ start, end })),
    outCycles: [...outCycles]
      .map(([start, end]) => ({ start, end }))
      .sort((a, b) => a.start.localeCompare(b.start)),
  };
}

/** The same day of the month `n` months away (a cycle starts on day 1 to 28). */
function monthsFrom(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1 + n, d)).toISOString().slice(0, 10);
}
