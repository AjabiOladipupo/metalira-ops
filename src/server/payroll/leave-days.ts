import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { formatLeaveDays } from "@/lib/leave/no-shift-text";
import { formatNaira, toKobo, type Kobo } from "@/lib/money";
import { leaveAnswerEffectSchema } from "@/lib/payroll/inputs";
import type { CapabilityPreview } from "@/server/capabilities/types";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { payChangeReason } from "./pay-exclusions";
import { calculateRun } from "./run";
import {
  draftRun,
  fromPayrollRunDbError,
  PAYROLL_PREPARERS,
  recalculateAndSave,
  targetOf,
} from "./runs";

/**
 * Leave days with no shift planned, on a payroll run (slice 12.10, docs/PHASE_12.md): whoever
 * prepares payroll says which of them were working days, per person and leave, with a reason. The
 * answer belongs to the leave, not the run, so a remade run keeps it; the database keeps every
 * version (`leave_day_answers`), refuses one's own record, Lira, other days and a cycle already
 * submitted or paid, and never lets the author approve a run it changes.
 */

type Client = SupabaseClient<Database>;
type Ctx = Pick<MutationContext, "supabase" | "organisationId">;

const dayList = z
  .string()
  .max(1000)
  .transform((v) => (v ? v.split(",") : []))
  .pipe(z.array(z.iso.date("Choose the days")).max(62, "Choose 62 days or fewer"));

export const leaveDaysSchema = z
  .object({
    runId: z.uuid(),
    requestId: z.uuid("Choose the leave"),
    /** The days answered, separated by commas. */
    days: dayList.refine((d) => d.length > 0, "Choose the days"),
    /** Which of them were working days. */
    working: dayList.optional().transform((v) => v ?? []),
    /** "true": take the answer for these days back. */
    takeBack: z
      .string()
      .optional()
      .transform((v) => v === "true"),
    reason: payChangeReason,
    noApproverKnown: z
      .string()
      .optional()
      .transform((v) => v === "on" || v === "true"),
  })
  .refine((v) => v.working.every((d) => v.days.includes(d)), "Choose days of this leave");

type Input = z.output<typeof leaveDaysSchema>;

const resultSchema = z
  .object({
    no_approver: z.boolean(),
    taken_days: z.number().multipleOf(0.5).nullable(),
    counted_days: z.number().multipleOf(0.5).nullable(),
  })
  .and(leaveAnswerEffectSchema);

async function callAnswer(ctx: Ctx, data: Input, dryRun: boolean) {
  const { data: raw, error } = await ctx.supabase.rpc("answer_leave_days", {
    p_organisation_id: ctx.organisationId,
    p_request_id: data.requestId,
    p_days: data.days,
    ...(data.takeBack ? {} : { p_working: data.working }),
    p_reason: data.reason,
    p_dry_run: dryRun,
    p_no_approver_known: data.noApproverKnown,
    p_run_id: data.runId,
  });
  if (error) {
    if (error.code === "MLLN0") throw new MutationError("forbidden", error.message);
    if (/^MLLN[1-4]$/.test(error.code) || error.code === "MLNP2")
      throw new MutationError("invalid", error.message);
    fromPayrollRunDbError(error);
  }
  return resultSchema.parse(raw);
}

const money = (k: Kobo | null) => (k === null ? "Can't be worked out yet" : formatNaira(k));

/** Whose leave it is, and no more of it: a role may show Payroll and hide Leave. */
async function personOf(ctx: Ctx, requestId: string) {
  const leave = await ctx.supabase.rpc("leave_dates", {
    p_organisation_id: ctx.organisationId,
    p_request_id: requestId,
  });
  const workerId = leave.data?.[0]?.worker_id;
  if (!workerId) throw new Error(`Could not read the leave (${leave.error?.code ?? "none"})`);
  const { data: who, error } = await ctx.supabase
    .from("workers")
    .select("first_name, last_name")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", workerId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the person (${error.code})`);
  return { workerId, who };
}

/** The database's own checks with nothing saved, and the person's pay before and after. */
export async function previewLeaveDays(ctx: Ctx, data: Input): Promise<CapabilityPreview> {
  const run = await draftRun(ctx.supabase, ctx.organisationId, data.runId);
  const [effect, person] = await Promise.all([
    callAnswer(ctx, data, true),
    personOf(ctx, data.requestId),
  ]);
  const { workerId, who } = person;
  const name = who ? `${who.first_name} ${who.last_name}`.trim() : "This person";
  const options = { workerIds: [workerId], itfApplies: run.itfApplies };
  const [before, after] = await Promise.all([
    calculateRun(ctx.supabase, ctx.organisationId, targetOf(run), options),
    calculateRun(ctx.supabase, ctx.organisationId, targetOf(run), {
      ...options,
      leaveAnswer: { workerId, requestId: data.requestId, effect },
    }),
  ]);
  const slip = (c: typeof before) =>
    c.workers.find((w) => w.workerId === workerId)?.payslip ?? null;
  const row = (label: string, pick: (p: NonNullable<ReturnType<typeof slip>>) => Kobo) => {
    const b = slip(before);
    const a = slip(after);
    return { label, before: money(b && pick(b)), after: money(a && pick(a)) };
  };
  const plural = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
  const taken = effect.taken_days;
  const counted = effect.counted_days;
  const balance =
    taken !== null && counted !== null && taken !== counted
      ? ` Their leave balance was charged ${plural(taken)} for this leave; counted this way it is ${plural(counted)}. The balance doesn't change by itself: adjust it under Leave if it should.`
      : "";
  const off = data.days.filter((d) => !data.working.includes(d));
  return {
    summary: data.takeBack
      ? `Takes back the answer for ${plural(data.days.length)} of ${name}'s leave: they count as they did before it. The run is recalculated.${balance}`
      : `Says ${plural(data.working.length)} of ${name}'s ${plural(data.days.length)} of leave with no shift ${data.working.length === 1 ? "was a working day" : "were working days"}. Those days count as leave, paid as the leave pays; the rest are days off. The run is recalculated, and whoever answers can't approve it.${balance}`,
    changes: [
      ...(data.takeBack
        ? [{ label: "Taken back", after: formatLeaveDays(data.days) }]
        : [
            { label: "Working days", after: formatLeaveDays(data.working) },
            { label: "Days off", after: formatLeaveDays(off) },
          ]),
      row("Pay before deductions", (p) => p.grossKobo),
      row("Net pay", (p) => p.netKobo),
      ...(balance ? [{ label: "Leave taken", before: `${taken}`, after: `${counted}` }] : []),
      { label: "Reason", after: data.reason },
    ],
    ...(effect.no_approver
      ? {
          mustTick: {
            name: "noApproverKnown",
            label:
              "I know that after this nobody can approve payroll: whoever answers can't also approve it. To clear it, take the answer back and ask someone who doesn't approve payroll.",
          },
        }
      : {}),
  };
}

export const leaveDaysSpec: MutationSpec<typeof leaveDaysSchema, { runId: string }> = {
  area: "payroll",
  module: "payroll",
  schema: leaveDaysSchema,
  roles: PAYROLL_PREPARERS,
  run: async (ctx) => {
    const run = await draftRun(ctx.supabase, ctx.organisationId, ctx.data.runId);
    await callAnswer(ctx, ctx.data, false);
    await recalculateAndSave(ctx, run);
    return { runId: run.id };
  },
};

// ---------------------------------------------------------------------------
// The run's list
// ---------------------------------------------------------------------------

const listSchema = z.array(
  z
    .object({
      worker_id: z.string(),
      name: z.string(),
      staff_id: z.string().nullable(),
      request_id: z.string(),
      type_name: z.string(),
      pay_percent: z.number().int().nullable(),
      start_date: z.iso.date(),
      end_date: z.iso.date(),
      own: z.boolean(),
      days: z.array(
        z.object({
          date: z.iso.date(),
          how: z.enum(["answer", "rotation", "weekly", "usual", "unclear"]),
          working: z.boolean(),
          applies: z.boolean(),
          can_answer: z.boolean(),
          part: z.boolean(),
          holiday: z.boolean(),
        }),
      ),
      answers: z.array(
        z.object({
          at: z.string(),
          by: z.string(),
          reason: z.string(),
          days: z.array(z.iso.date()),
          working: z.array(z.iso.date()).nullable(),
        }),
      ),
    })
    .transform((p) => ({
      workerId: p.worker_id,
      name: p.name,
      staffId: p.staff_id ?? "",
      requestId: p.request_id,
      typeName: p.type_name,
      payPercent: p.pay_percent,
      startDate: p.start_date,
      endDate: p.end_date,
      own: p.own,
      days: p.days.map(({ can_answer, ...d }) => ({ ...d, canAnswer: can_answer })),
      answers: p.answers,
    })),
);

export type LeaveDaysPerson = z.output<typeof listSchema>[number] & {
  /** What this person's answers change on this run before tax, as last calculated. */
  effectKobo: Kobo | null;
};

/** The run's people with approved leave on days with no shift, how each day counts and who said so. */
export async function loadLeaveDays(
  supabase: Client,
  organisationId: string,
  runId: string,
): Promise<LeaveDaysPerson[]> {
  const { data, error } = await supabase.rpc("payroll_leave_days", {
    p_organisation_id: organisationId,
    p_run_id: runId,
  });
  if (error) throw new Error(`Could not read the leave days with no shift (${error.code})`);
  const people = listSchema.parse(data);
  const answered = [
    ...new Set(people.filter((p) => p.days.some((d) => d.how === "answer")).map((p) => p.workerId)),
  ];
  const effects = new Map<string, Kobo>();
  for (let i = 0; i < answered.length; i += 100) {
    const { data: slips, error: slipError } = await supabase
      .from("payslips")
      .select("worker_id, trace")
      .eq("organisation_id", organisationId)
      .eq("run_id", runId)
      .in("worker_id", answered.slice(i, i + 100));
    if (slipError) throw new Error(`Could not read the payslips (${slipError.code})`);
    for (const s of slips) {
      const steps = (s.trace as { steps?: { step: string; value_kobo: string | null }[] }).steps;
      const step = steps?.find((x) => x.step === "leave_no_shift_answer");
      if (step?.value_kobo) effects.set(s.worker_id, toKobo(step.value_kobo));
    }
  }
  return people.map((p) => ({ ...p, effectKobo: effects.get(p.workerId) ?? null }));
}
