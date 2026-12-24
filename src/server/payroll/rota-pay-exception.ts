import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { formatLeaveRange } from "@/lib/leave/requests";
import type { RotaPayException } from "@/lib/payroll/office-pay";
import type { CapabilityPreview } from "@/server/capabilities/types";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";
import { readAllById } from "@/server/supabase/read-all";

import { loadPayPeriod } from "./inputs";
import { NOT_THERE_YET, OFFICE_PAY_WRITERS } from "./office-pay";
import { payChangeReason } from "./pay-exclusions";

/**
 * "Use usual days" for one person for one pay cycle (slice 12.7, money review H3), or back to the
 * rota. The way to put right a rota that wasn't planned, once its days have passed. The database
 * decides everything (`public.set_rota_pay_exception`); this words its answer. Never through Lira.
 */

type Ctx = Pick<MutationContext, "supabase" | "organisationId">;

export const rotaPayExceptionSchema = z.object({
  workerId: z.uuid("Choose the person"),
  periodStart: z.iso.date("Choose the pay cycle"),
  usualDays: z.enum(["yes", "no"], "Choose one"),
  reason: payChangeReason,
  noApproverKnown: z
    .string()
    .optional()
    .transform((v) => v === "on" || v === "true"),
});

type Input = z.output<typeof rotaPayExceptionSchema>;

const resultSchema = z.object({ no_approver: z.boolean() });

async function callSet(ctx: Ctx, data: Input, dryRun: boolean) {
  const { data: raw, error } = await ctx.supabase.rpc("set_rota_pay_exception", {
    p_organisation_id: ctx.organisationId,
    p_worker_id: data.workerId,
    p_period_start: data.periodStart,
    p_usual_days: data.usualDays === "yes",
    p_reason: data.reason,
    p_dry_run: dryRun,
    p_no_approver_known: data.noApproverKnown,
  });
  if (error) {
    if (error.code === "42501") {
      throw new MutationError(
        "forbidden",
        "Your role can't change how someone's working days count. The owner or HR does.",
      );
    }
    if (["MLOR0", "MLPOW", "MLAR1"].includes(error.code)) {
      throw new MutationError("forbidden", error.message);
    }
    if (/^MLOR[0-9]$/.test(error.code) || ["MLNP2", "22023"].includes(error.code)) {
      throw new MutationError("invalid", error.message);
    }
    throw new Error(`Database refused the change (${error.code})`);
  }
  return resultSchema.parse(raw);
}

/** The database's own checks with nothing saved, and what the change does. */
export async function previewRotaPayException(ctx: Ctx, data: Input): Promise<CapabilityPreview> {
  const [r, worker, period] = await Promise.all([
    callSet(ctx, data, true),
    ctx.supabase
      .from("workers")
      .select("first_name, last_name")
      .eq("organisation_id", ctx.organisationId)
      .eq("id", data.workerId)
      .maybeSingle(),
    loadPayPeriod(ctx.supabase, ctx.organisationId, data.periodStart),
  ]);
  const name = worker.data ? `${worker.data.first_name} ${worker.data.last_name}` : "This person";
  const usual = data.usualDays === "yes";
  const cycle = formatLeaveRange(period.start, period.end);
  return {
    summary: usual
      ? `${name}'s usual days decide their working days in this pay cycle, whatever the rota says. The rota isn't changed, and the next pay cycle follows it again. Whoever approves the run sees this and your reason, and you can't approve it yourself. Recalculate the run afterwards to see their pay.`
      : `The rota decides ${name}'s working days in this pay cycle again. Whoever approves the run sees this and your reason, and unless only you had set it, you can't approve it yourself. Recalculate the run afterwards to see their pay.`,
    changes: [
      {
        label: `Working days, ${cycle}`,
        before: usual ? "The rota" : "Usual days",
        after: usual ? "Usual days" : "The rota",
      },
      { label: "Reason", after: data.reason },
    ],
    ...(r.no_approver
      ? {
          mustTick: {
            name: "noApproverKnown",
            label:
              "I know that after this nobody can approve this payroll: whoever sets this can't, and nobody else can. To avoid it, ask someone who doesn't approve payroll to do it.",
          },
        }
      : {}),
  };
}

export const previewRotaPayExceptionSpec: MutationSpec<
  typeof rotaPayExceptionSchema,
  CapabilityPreview
> = {
  area: "payroll",
  module: "payroll",
  schema: rotaPayExceptionSchema,
  roles: OFFICE_PAY_WRITERS,
  run: (ctx) => previewRotaPayException(ctx, ctx.data),
};

export const rotaPayExceptionSpec: MutationSpec<typeof rotaPayExceptionSchema, null> = {
  area: "payroll",
  module: "payroll",
  schema: rotaPayExceptionSchema,
  roles: OFFICE_PAY_WRITERS,
  run: async (ctx) => {
    await callSet(ctx, ctx.data, false);
    return null;
  },
};

/**
 * Everyone on their usual days for a pay cycle although their place follows the rota, and everyone
 * put back on the rota after it (`putBack`), so whoever approves sees both.
 */
export async function loadRotaPayExceptions(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  periodStart: string,
): Promise<RotaPayException[]> {
  const { data, error } = await readAllById(() =>
    supabase
      .from("rota_pay_exceptions")
      .select(
        "id, worker_id, version, usual_days, reason, created_by, created_at, workers(first_name, last_name)",
      )
      .eq("organisation_id", organisationId)
      .eq("period_start", periodStart),
  );
  data.sort((a, b) => b.version - a.version);
  if (error) {
    if (NOT_THERE_YET.has(error.code)) return [];
    throw new Error(`Could not read who is on their usual days (${error.code})`);
  }
  const newest = new Map<string, (typeof data)[number]>();
  for (const r of data) if (!newest.has(r.worker_id)) newest.set(r.worker_id, r);
  const rows = [...newest.values()];
  const names = new Map<string, string>();
  if (rows.length > 0) {
    const { data: profiles } = await supabase
      .from("profiles")
      .select("user_id, full_name")
      .in("user_id", [...new Set(rows.map((r) => r.created_by))].slice(0, 200));
    for (const p of profiles ?? []) if (p.full_name) names.set(p.user_id, p.full_name);
  }
  return rows
    .map((r) => ({
      workerId: r.worker_id,
      name: r.workers ? `${r.workers.first_name} ${r.workers.last_name}` : "Someone",
      reason: r.reason,
      byName: names.get(r.created_by) ?? null,
      at: r.created_at,
      putBack: !r.usual_days,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
