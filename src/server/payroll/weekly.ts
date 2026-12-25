/**
 * Slice 3.9 weekly pay: the company's switch, who is paid by the week and preparing a week's run.
 * The rules are in the database (migration 20270115170000); a weekly run is an off-cycle run, so it
 * is worked out, approved by a second person and paid as any other.
 */

import { z } from "zod";

import { MutationError, type MutationSpec } from "@/server/identity/mutate";

import { PAYROLL_PREPARERS, draftRun, recalculateAndSave } from "./runs";

function refuse(error: { code: string; message: string }): never {
  if (error.code === "42501" || error.code === "MLAR1" || error.code === "MLPOW") {
    throw new MutationError("forbidden", error.message);
  }
  if (/^ML/.test(error.code) || error.code === "22023") {
    throw new MutationError("invalid", error.message);
  }
  throw new Error(`Database refused the change (${error.code})`);
}

export const weeklyPaySwitchSchema = z.object({ enabled: z.enum(["true", "false"]) });

export const weeklyPaySwitchSpec: MutationSpec<typeof weeklyPaySwitchSchema, null> = {
  area: "payroll",
  module: "payroll",
  schema: weeklyPaySwitchSchema,
  roles: ["owner", "super_admin"],
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_weekly_pay", {
      p_organisation_id: organisationId,
      p_enabled: data.enabled === "true",
    });
    if (error) refuse(error);
    return null;
  },
};

export const weeklyPersonSchema = z.object({
  workerId: z.uuid(),
  weekly: z.enum(["true", "false"]),
  effectiveFrom: z.iso.date(),
});

export const weeklyPersonSpec: MutationSpec<typeof weeklyPersonSchema, null> = {
  area: "payroll",
  module: "payroll",
  schema: weeklyPersonSchema,
  roles: PAYROLL_PREPARERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_worker_weekly_pay", {
      p_organisation_id: organisationId,
      p_worker_id: data.workerId,
      p_weekly: data.weekly === "true",
      p_effective_from: data.effectiveFrom,
    });
    if (error) refuse(error);
    return null;
  },
};

export const weeklyRunSchema = z.object({ weekStart: z.iso.date(), payDate: z.iso.date() });

export const weeklyRunSpec: MutationSpec<typeof weeklyRunSchema, { runId: string }> = {
  area: "payroll",
  module: "payroll",
  schema: weeklyRunSchema,
  roles: PAYROLL_PREPARERS,
  run: async (ctx) => {
    const { data: runId, error } = await ctx.supabase.rpc("create_weekly_run", {
      p_organisation_id: ctx.organisationId,
      p_week_start: ctx.data.weekStart,
      p_pay_date: ctx.data.payDate,
    });
    if (error) refuse(error);
    // Worked out at once; if that fails the draft stays, and the person is told why.
    try {
      await recalculateAndSave(ctx, await draftRun(ctx.supabase, ctx.organisationId, runId));
    } catch (e) {
      console.error("payroll.weekly_calculate_failed:", e instanceof Error ? e.name : "unknown");
      const why = e instanceof MutationError ? ` ${e.message}` : "";
      throw new MutationError(
        "invalid",
        `The week's run was made but couldn't be worked out. Open it under payroll runs and recalculate.${why}`,
      );
    }
    return { runId };
  },
};
