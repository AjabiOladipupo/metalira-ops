import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { cache } from "react";
import { z } from "zod";

import { refusalText } from "@/lib/refusals";
import {
  NO_STAFF_PARTS,
  STAFF_PART_IDS,
  STAFF_PART_SETTERS,
  type StaffPartId,
  type StaffParts,
} from "@/lib/staff-parts";
import { createServerSupabase } from "@/lib/supabase/server";
import type { Database } from "@/types/db";

import { MutationError, type MutationSpec } from "./mutate";

/**
 * The staff file's switches (slice 2.1). Read apart from the company, so a deploy that reaches production
 * before the migration still loads every page: any error, or People off, reads as off, the side that
 * shows nothing. The database refuses for itself whatever this says.
 */
export async function readStaffParts(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<StaffParts> {
  try {
    const { data, error } = await supabase
      .from("organisations")
      .select(
        "people_enabled, documents_enabled, letters_enabled, checklists_enabled, equipment_enabled, training_enabled, surveys_enabled, headcount_enabled, goals_enabled, hiring_enabled, reviews_enabled, pay_reviews_enabled",
      )
      .eq("id", organisationId)
      .maybeSingle();
    if (error || !data?.people_enabled) return NO_STAFF_PARTS;
    return {
      documents: data.documents_enabled === true,
      letters: data.letters_enabled === true,
      checklists: data.checklists_enabled === true,
      equipment: data.equipment_enabled === true,
      training: data.training_enabled === true,
      surveys: data.surveys_enabled === true,
      headcount: data.headcount_enabled === true,
      goals: data.goals_enabled === true,
      hiring: data.hiring_enabled === true,
      reviews: data.reviews_enabled === true,
      pay_reviews: data.pay_reviews_enabled === true,
    };
  } catch {
    return NO_STAFF_PARTS;
  }
}

/** The same, once per request, for pages. */
export const getStaffParts = cache(async (organisationId: string): Promise<StaffParts> =>
  readStaffParts(await createServerSupabase(), organisationId),
);

export const setStaffPartSchema = z.object({
  part: z.enum(STAFF_PART_IDS),
  on: z.boolean(),
});

/** Settings > App and features > Personal files: one part on or off. Audited company.staff_part_changed. */
export const setStaffPartSpec: MutationSpec<
  typeof setStaffPartSchema,
  { part: StaffPartId; on: boolean; changed: boolean }
> = {
  area: "settings",
  schema: setStaffPartSchema,
  roles: STAFF_PART_SETTERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("set_staff_part", {
      p_organisation_id: organisationId,
      p_part: data.part,
      p_enabled: data.on,
    });
    if (error) {
      if (error.code === "42501") {
        throw new MutationError("forbidden", "Your role can't make this change.");
      }
      // The database's own sentence says which part, and what is off.
      if (error.code === "MLAR1" || error.code === "MLMO5") {
        throw new MutationError("forbidden", error.message);
      }
      const plain = refusalText(error.code);
      if (plain) throw new MutationError("forbidden", plain);
      throw new Error(`Could not switch the part (${error.code})`);
    }
    return {
      part: data.part,
      on: data.on,
      changed: (saved as { changed?: unknown } | null)?.changed === true,
    };
  },
};
