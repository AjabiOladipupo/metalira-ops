import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { DEFAULT_BRIEF_TIME, isBriefMode, type BriefMode, type BriefState } from "@/lib/brief";
import type { Database } from "@/types/db";

type Client = SupabaseClient<Database>;

const stateSchema = z.union([
  z.object({ state: z.enum(["off", "paused", "held"]) }),
  z
    .object({
      state: z.literal("on"),
      manager: z.boolean(),
      today: z.iso.date(),
      time: z.string().regex(/^\d{2}:\d{2}$/),
      time_zone: z.string(),
      working: z.boolean(),
      ready: z.boolean(),
      morning: z.boolean(),
      stopped: z.boolean(),
      seen: z.boolean(),
      since: z.string(),
      next_on: z.iso.date().nullable(),
      next_day: z.iso.date().nullable(),
    })
    .transform(({ time_zone, next_on, next_day, ...rest }) => ({
      ...rest,
      timeZone: time_zone,
      nextOn: next_on,
      nextDay: next_day,
    })),
]);

/** The signed-in person's own brief in this company (slice ML.1): the database decides. */
export async function loadBriefState(
  supabase: Client,
  organisationId: string,
): Promise<BriefState> {
  const { data, error } = await supabase.rpc("morning_brief_state", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read the morning brief (${error.code})`);
  return stateSchema.parse(data);
}

export interface CompanyBrief {
  mode: BriefMode;
  time: string;
}

/** The company's switch, for Settings. A failed read shows as off (between deploy and migration). */
export async function loadCompanyBrief(
  supabase: Client,
  organisationId: string,
): Promise<CompanyBrief> {
  const { data, error } = await supabase
    .from("organisations")
    .select("brief_mode, brief_time")
    .eq("id", organisationId)
    .maybeSingle();
  if (error) console.error(`brief.switch_read_failed: ${error.code}`);
  return {
    mode: isBriefMode(data?.brief_mode) ? data.brief_mode : "off",
    time: data?.brief_time?.slice(0, 5) ?? DEFAULT_BRIEF_TIME,
  };
}
