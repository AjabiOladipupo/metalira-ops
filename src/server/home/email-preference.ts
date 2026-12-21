import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

/**
 * The manager's own morning-email switch (slice 11.14, docs/PHASE_11.md "11.14"), as a
 * `mutate()` spec. Any manager of the company sets their own: the role check here is only the
 * app's first gate, the database (`set_daily_email`) checks that the caller is a manager of that
 * company, adds a history row only when the answer changes, audits it and refuses Lira (MLEM0).
 * No part of the app is involved (area null): it is the person's own setting.
 */

/** The packs that make someone a manager (the database's private.manager_packs()). */
export const MANAGER_PACKS = [
  "owner",
  "super_admin",
  "admin",
  "hr",
  "finance",
  "ops_manager",
  "line_manager",
] as const;

export const dailyEmailSchema = z.object({
  on: z.enum(["on", "off"], "Choose on or off").transform((v) => v === "on"),
});

export interface DailyEmailResult {
  dailyEmail: boolean;
  changed: boolean;
}

export const setDailyEmailSpec = {
  area: null,
  schema: dailyEmailSchema,
  roles: MANAGER_PACKS,
  run: async ({ supabase, organisationId, data }): Promise<DailyEmailResult> => {
    const { data: result, error } = await supabase.rpc("set_daily_email", {
      p_organisation_id: organisationId,
      p_on: data.on,
    });
    // The database's refusals (MLEM0, MLEM1, MLEM3) get their plain words from `mutate()`.
    if (error)
      throw new Error(`Could not save the email setting (${error.code})`, { cause: error });
    const row = (result ?? {}) as { daily_email?: unknown; changed?: unknown };
    return { dailyEmail: row.daily_email === true, changed: row.changed === true };
  },
} satisfies MutationSpec<typeof dailyEmailSchema, DailyEmailResult>;

/**
 * Whether the signed-in manager has the morning email on in this company: their latest row, else
 * on (the default). Read under their own RLS, so another person's choice is never visible. A
 * failed read says on, which is the default; the page still shows what the database holds next
 * time it loads.
 */
export async function loadDailyEmail(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("manager_email_preferences")
    .select("daily_email")
    .eq("organisation_id", organisationId)
    .order("set_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return true;
  return data?.daily_email ?? true;
}
