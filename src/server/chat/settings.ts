import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { isChatMode, type ChatMode } from "@/lib/chat";
import { errorSummary } from "@/lib/observability/scrub";
import { refusalText } from "@/lib/refusals";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { setCompanyChatSchema } from "./schemas";

/**
 * Slice 14.0: Settings > Company > Team chat. An owner turns it on for managers or for everyone, or
 * off. Never through Lira (MLCH0), not on the Services plan (MLCH2), not while Metalira support has
 * paused it (MLFK1). Audited as company.chat_changed.
 */
export const setCompanyChatSpec: MutationSpec<
  typeof setCompanyChatSchema,
  { mode: ChatMode; changed: boolean }
> = {
  area: "settings",
  schema: setCompanyChatSchema,
  roles: ["owner"],
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("set_company_chat", {
      p_organisation_id: organisationId,
      p_mode: data.mode,
    });
    if (error) {
      if (error.code === "42501") {
        throw new MutationError("forbidden", "Only an owner can switch team chat.");
      }
      const plain = refusalText(error.code);
      if (plain) throw new MutationError("forbidden", plain);
      throw new Error(`Could not switch team chat (${error.code})`);
    }
    const row = saved as { mode?: unknown; changed?: unknown } | null;
    return {
      mode: isChatMode(row?.mode) ? row.mode : data.mode,
      changed: row?.changed === true,
    };
  },
};

const switchPreviewSchema = z.object({ people: z.number(), stays: z.number() });
export type ChatSwitchPreview = z.output<typeof switchPreviewSchema>;

/**
 * What "managers only" would do now: how many people on the phone app leave groups, and how many
 * places in groups that ends. For owners; null when it couldn't be read.
 */
export async function loadChatSwitchPreview(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<ChatSwitchPreview | null> {
  const { data, error } = await supabase.rpc("chat_switch_preview", {
    p_organisation_id: organisationId,
  });
  const read = error ? null : switchPreviewSchema.safeParse(data);
  if (read?.success) return read.data;
  console.error("chat.switch_preview_failed:", errorSummary(new Error(error?.code ?? "shape")));
  return null;
}

/**
 * The company's switch, read apart from the rest of the company: until the column is there (between
 * a deploy and its migration), team chat reads as off and the page still opens.
 */
export async function loadChatMode(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<ChatMode> {
  const { data, error } = await supabase
    .from("organisations")
    .select("chat_mode")
    .eq("id", organisationId)
    .maybeSingle();
  if (error) {
    console.error("chat.mode_read_failed:", errorSummary(new Error(error.code)));
    return "off";
  }
  return isChatMode(data?.chat_mode) ? data.chat_mode : "off";
}
