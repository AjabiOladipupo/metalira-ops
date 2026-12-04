import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { formatDate } from "@/lib/dates";
import type { CapabilityPreview } from "@/server/capabilities/types";
import type { MutationContext, MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { TAX_RECORD_WRITERS, fromTaxRecordsDbError } from "./tax-records";

/**
 * The rotation deduction clause (slice L2.19; the employment lawyer's answer of 4 Dec 2026): an
 * unapproved day off on a rotation may be deducted only when the employment contract or handbook
 * states it. The owner or HR confirms (or withdraws) the statement below from a date, on
 * Settings > Payroll rules; dated, insert-only and audited (`payroll_rotation_clause`). A pay cycle
 * (20th to 19th) deducts only when the statement in force on its first day is confirmed; without
 * it the run shows each would-be deduction as a warning only. Module: payroll.
 */

type Client = SupabaseClient<Database>;
type Ctx = Pick<MutationContext, "supabase" | "organisationId">;

/** The exact words the company confirms (the database stores the same text with each row). */
export const ROTATION_CLAUSE_STATEMENT =
  "Our contracts or handbook state that unapproved days off on a rotation are deducted at monthly gross × days ÷ rostered working days";

export const rotationClauseSchema = z.object({
  confirmed: z
    .union([z.boolean(), z.string()])
    .transform((v) => v === true || v === "true" || v === "on"),
  /** From when: a pay cycle uses the statement in force on its first day (the 20th). */
  effectiveFrom: z.iso.date("Choose the date it applies from"),
});

export interface RotationClauseState {
  confirmed: boolean;
  /** The row in force today, if any. */
  effectiveFrom: string | null;
  createdAt: string | null;
}

/** The statement in force on a date: the latest dated row from that date or before. */
export async function rotationClauseOn(
  supabase: Client,
  organisationId: string,
  on: string,
): Promise<RotationClauseState> {
  const { data, error } = await supabase
    .from("payroll_rotation_clause")
    .select("confirmed, effective_from, created_at")
    .eq("organisation_id", organisationId)
    .lte("effective_from", on)
    .order("effective_from", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(`Could not read the rotation clause (${error.code})`);
  const row = data?.[0];
  return {
    confirmed: row?.confirmed === true,
    effectiveFrom: row?.effective_from ?? null,
    createdAt: row?.created_at ?? null,
  };
}

export async function previewRotationClause(
  ctx: Ctx,
  data: z.output<typeof rotationClauseSchema>,
): Promise<CapabilityPreview> {
  const before = await rotationClauseOn(ctx.supabase, ctx.organisationId, data.effectiveFrom);
  return {
    summary: data.confirmed
      ? `Confirms from ${formatDate(data.effectiveFrom)}: "${ROTATION_CLAUSE_STATEMENT}". Pay cycles starting from then deduct a rotation worker's unapproved days off.`
      : `Withdraws the statement from ${formatDate(data.effectiveFrom)}. Pay cycles starting from then deduct nothing for unapproved days off on a rotation; the run shows each as a warning.`,
    changes: [
      {
        label: "Contract clause confirmed",
        before: before.confirmed ? "Yes" : "No",
        after: data.confirmed ? "Yes" : "No",
      },
    ],
  };
}

export const rotationClauseSpec: MutationSpec<typeof rotationClauseSchema, null> = {
  area: "payroll",
  module: "payroll",
  schema: rotationClauseSchema,
  roles: TAX_RECORD_WRITERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_rotation_clause", {
      p_organisation_id: organisationId,
      p_confirmed: data.confirmed,
      p_effective_from: data.effectiveFrom,
    });
    if (error) fromTaxRecordsDbError(error);
    return null;
  },
};
