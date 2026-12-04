import "server-only";

import type { PostgrestError } from "@supabase/supabase-js";
import { z } from "zod";

import type { ManagerRole } from "@/lib/roles";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";

/**
 * Recorded jobs (slice 6.1, docs/PHASE_6.md decision 5): "Record a completed job" on a live
 * per_job contract and cancelling one while it is unbilled. Each is one SQL function run with the
 * signed-in user's own client (public.record_job, public.cancel_job), which checks the role again
 * (owner, finance, ops_manager), writes the Work Unit and an audit event in one transaction.
 * Work Units have no write grant for anyone.
 */

/** Who records and cancels jobs. */
export const JOB_RECORDERS = [
  "owner",
  "super_admin",
  "finance",
  "ops_manager",
] as const satisfies readonly ManagerRole[];

const NO_URL = /:\/\/|www\./i;
const PLAIN = /^[^\p{Cc}<>]*$/u;

const plain = (max: number, required: string) =>
  z
    .string()
    .max(max * 4)
    .transform((v) => v.replace(/\s+/g, " ").trim())
    .refine((v) => v.length > 0, required)
    .refine((v) => v.length <= max, `${max} characters or fewer`)
    .refine((v) => PLAIN.test(v), "Plain text only")
    .refine((v) => !NO_URL.test(v), "Leave out web addresses");

/** The rate line as the form sends it: role and band joined by a tab. */
const rateKey = z
  .string()
  .max(200)
  .transform((v, ctx) => {
    const [role = "", band = ""] = v.split("\t");
    if (!role.trim()) {
      ctx.addIssue({ code: "custom", message: "Choose the job rate" });
      return z.NEVER;
    }
    return { role: role.trim(), band: band.trim() || "standard" };
  });

export const recordJobSchema = z.object({
  contractId: z.uuid("Choose a contract"),
  /**
   * Blank for a services company's job with no site (FP.2): the database puts it on the client's
   * hidden "No fixed site". A workforce company's blank site is refused there (MLJB4).
   */
  siteId: z
    .union([z.uuid("Choose a site"), z.literal("")])
    .optional()
    .transform((v) => (v ? v : null)),
  workDate: z.iso.date("Choose the day the job was done"),
  rateKey,
  quantity: z.coerce
    .number("Enter how many")
    .int("Enter a whole number")
    .min(1, "Enter at least 1")
    .max(10_000, "Up to 10,000"),
  description: plain(300, "Describe the job"),
  workerId: z
    .union([z.uuid("Choose a person"), z.literal("")])
    .optional()
    .transform((v) => (v ? v : null)),
});

export const cancelJobSchema = z.object({
  workUnitId: z.uuid("Choose a job"),
  reason: plain(500, "Say why the job is cancelled"),
});

const FIELD: Record<string, string> = {
  MLJB1: "contractId",
  MLJB2: "contractId",
  MLJB3: "workDate",
  MLJB4: "siteId",
  MLJB5: "rateKey",
  MLJB6: "quantity",
  MLJB8: "workerId",
};

/** Database refusals in plain English, under the field they belong to. */
export function fromJobDbError(error: PostgrestError, reasonField = "description"): never {
  if (error.code === "42501") {
    throw new MutationError("forbidden", "Your role can't record jobs.");
  }
  if (error.code === "P0002") {
    throw new MutationError("invalid", `${error.message} Reload the page.`);
  }
  if (/^MLJB\d$/.test(error.code) || error.code === "MLHO4" || error.code === "MLINB") {
    const field = error.code === "MLJB7" ? reasonField : FIELD[error.code];
    throw new MutationError("invalid", error.message, field ? { [field]: error.message } : {});
  }
  throw new Error(`Database refused the change (${error.code}): ${error.message}`);
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

export interface RecordJobResult {
  workUnitId: string;
  contractId: string;
}

export const recordJobSpec: MutationSpec<typeof recordJobSchema, RecordJobResult> = {
  area: "clients",
  schema: recordJobSchema,
  roles: JOB_RECORDERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: result, error } = await supabase.rpc("record_job", {
      p_organisation_id: organisationId,
      p_contract_id: data.contractId,
      // Null is allowed for a services company (FP.2); the generated type can't say so.
      p_site_id: data.siteId as string,
      p_work_date: data.workDate,
      p_role: data.rateKey.role,
      p_band: data.rateKey.band,
      p_quantity: data.quantity,
      p_description: data.description,
      ...(data.workerId ? { p_worker_id: data.workerId } : {}),
    });
    if (error) fromJobDbError(error);
    return { workUnitId: String(record(result).work_unit_id ?? ""), contractId: data.contractId };
  },
};

export function recordJob(input: unknown) {
  return mutate(recordJobSpec, input);
}

export const cancelJobSpec: MutationSpec<typeof cancelJobSchema, { workUnitId: string }> = {
  area: "clients",
  schema: cancelJobSchema,
  roles: JOB_RECORDERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("cancel_job", {
      p_organisation_id: organisationId,
      p_work_unit_id: data.workUnitId,
      p_reason: data.reason,
    });
    if (error) fromJobDbError(error, "reason");
    return { workUnitId: data.workUnitId };
  },
};

export function cancelJob(input: unknown) {
  return mutate(cancelJobSpec, input);
}
