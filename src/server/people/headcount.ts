import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { HEADCOUNT_KEEPERS, type HeadcountLine } from "@/lib/headcount-plan";
import { refusalText } from "@/lib/refusals";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

/**
 * Headcount plan (slice 5.3a). The database checks who, the switch and every value; this turns its
 * refusals into words. Nothing here reads pay, and nothing reaches Lira.
 */
type Client = SupabaseClient<Database>;

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-01$/, "Choose a month.");

export const setHeadcountSchema = z
  .object({
    siteId: z.uuid().nullable().default(null),
    departmentId: z.uuid().nullable().default(null),
    jobTitle: z.string().trim().max(200, "Keep it to 200 characters.").default(""),
    fromMonth: month,
    /** Null: stop planning this line from that month. */
    planned: z
      .number("Type how many people.")
      .int("Type a whole number.")
      .min(0, "0 or more.")
      .max(10000, "10,000 at most.")
      .nullable(),
  })
  .refine((v) => (v.siteId === null) !== (v.departmentId === null), {
    message: "Choose a place.",
    path: ["place"],
  });

export function fromHeadcountDbError(error: PostgrestError): never {
  if (["42501", "MLAR1", "MLNH0"].includes(error.code)) {
    throw new MutationError("forbidden", error.message);
  }
  if (/^(MLNH[123]|22023)$/.test(error.code)) throw new MutationError("invalid", error.message);
  const words = refusalText(error.code);
  if (words) throw new MutationError("invalid", words, {}, { cause: error });
  throw new Error(`Database refused the change (${error.code})`);
}

export const setHeadcountSpec: MutationSpec<typeof setHeadcountSchema, { id: string }> = {
  area: "people",
  module: "people",
  schema: setHeadcountSchema,
  roles: HEADCOUNT_KEEPERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: id, error } = await supabase.rpc("set_headcount_plan", {
      p_organisation_id: organisationId,
      p_from_month: data.fromMonth,
      p_planned: data.planned ?? undefined,
      p_site_id: data.siteId ?? undefined,
      p_department_id: data.departmentId ?? undefined,
      p_job_title: data.jobTitle || undefined,
    });
    if (error) fromHeadcountDbError(error);
    return { id: id as string };
  },
};

const view = z.array(
  z.object({
    siteId: z.string().nullable(),
    departmentId: z.string().nullable(),
    jobTitle: z.string().nullable(),
    place: z.string(),
    months: z.array(
      z.object({ month: z.string(), planned: z.number().nullable(), actual: z.number() }),
    ),
    changes: z.array(z.object({ month: z.string(), planned: z.number().nullable() })),
  }),
);

export async function loadHeadcount(
  supabase: Client,
  organisationId: string,
  firstMonth: string,
  months: number,
): Promise<HeadcountLine[]> {
  const { data, error } = await supabase.rpc("headcount_view", {
    p_organisation_id: organisationId,
    p_first_month: firstMonth,
    p_months: months,
  });
  if (error) throw new Error(`Could not read the headcount plan (${error.code})`);
  return view.parse(data);
}
