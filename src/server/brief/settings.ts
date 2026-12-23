import "server-only";

import { z } from "zod";

import { BRIEF_MODES, BRIEF_TIMES } from "@/lib/brief";
import { refusalText } from "@/lib/refusals";
import { MANAGER_PACKS } from "@/server/home/email-preference";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";

export const setCompanyBriefSchema = z.object({
  mode: z.enum(BRIEF_MODES, "Choose off, managers only or everyone."),
  time: z
    .string("Choose a time.")
    .refine((t) => BRIEF_TIMES.includes(t), "Choose a time between 05:00 and 11:00."),
});

/** A database refusal in plain words, or a plain error with its code only. */
function refused(error: { code: string }, what: string, forbidden: string): never {
  const plain = error.code === "42501" ? forbidden : refusalText(error.code);
  if (plain) throw new MutationError("forbidden", plain);
  throw new Error(`Could not ${what} (${error.code})`);
}

/**
 * Slice ML.1: Settings > App and features > Morning brief. An owner chooses who gets it and when. Never
 * through Lira (MLMB0), not while Metalira support has paused Lira (MLFK1). Audited as
 * company.brief_changed.
 */
export const setCompanyBriefSpec: MutationSpec<typeof setCompanyBriefSchema, { changed: boolean }> =
  {
    area: "settings",
    schema: setCompanyBriefSchema,
    roles: ["owner"],
    run: async ({ supabase, organisationId, data }) => {
      const { data: saved, error } = await supabase.rpc("set_company_brief", {
        p_organisation_id: organisationId,
        p_mode: data.mode,
        p_time: data.time,
      });
      if (error) refused(error, "switch the brief", "Only an owner can switch the morning brief.");
      return { changed: (saved as { changed?: unknown } | null)?.changed === true };
    },
  };

export const setMyBriefSchema = z.object({ on: z.boolean("Choose on or off.") });

/** A manager stops or starts their own. Theirs alone, so it belongs to no part of the app. */
export const setMyBriefSpec: MutationSpec<typeof setMyBriefSchema, { on: boolean }> = {
  area: null,
  schema: setMyBriefSchema,
  roles: MANAGER_PACKS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_my_morning_brief", {
      p_organisation_id: organisationId,
      p_on: data.on,
    });
    if (error) refused(error, "change your brief", "The morning brief is off for you.");
    return { on: data.on };
  },
};
