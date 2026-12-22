import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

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
