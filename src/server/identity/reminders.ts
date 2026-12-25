import "server-only";

import { z } from "zod";

import { REMINDER_IDS, REMINDER_SETTERS, type ReminderId } from "@/lib/reminders";
import { refusalText } from "@/lib/refusals";

import { MutationError, type MutationSpec } from "./mutate";

export const setReminderSchema = z.object({
  reminder: z.enum(REMINDER_IDS),
  on: z.boolean(),
});

/** Settings > App and features > Reminders (slice 4.5): one switch. Audited as a company change. */
export const setReminderSpec: MutationSpec<
  typeof setReminderSchema,
  { reminder: ReminderId; on: boolean; changed: boolean }
> = {
  area: "settings",
  schema: setReminderSchema,
  roles: REMINDER_SETTERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: changed, error } = await supabase.rpc("set_reminder", {
      p_organisation_id: organisationId,
      p_kind: data.reminder,
      p_on: data.on,
    });
    if (error) {
      if (error.code === "42501") {
        throw new MutationError("forbidden", "Your role can't make this change.");
      }
      const plain = refusalText(error.code);
      if (plain) throw new MutationError("forbidden", plain);
      throw new Error(`Could not switch the reminder (${error.code})`);
    }
    return { reminder: data.reminder, on: data.on, changed: changed === true };
  },
};
