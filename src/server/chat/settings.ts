import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  CHAT_GROUP_KINDS,
  CHAT_GROUP_WRITERS,
  isChatMode,
  type ChatGroupKind,
  type ChatGroupKinds,
  type ChatMode,
} from "@/lib/chat";
import { errorSummary } from "@/lib/observability/scrub";
import { refusalText } from "@/lib/refusals";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { setAlertHoursSchema, setCompanyChatGroupsSchema, setCompanyChatSchema } from "./schemas";

function refuse(error: { code: string }): never {
  if (error.code === "42501") {
    throw new MutationError("forbidden", "Only an owner can switch team chat.");
  }
  const plain = refusalText(error.code);
  if (plain) throw new MutationError("forbidden", plain);
  throw new Error(`Could not switch team chat (${error.code})`);
}

/**
 * Slice 14.0: Settings > App and features > Team chat. An owner turns it on for managers or for everyone, or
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
    if (error) refuse(error);
    const row = saved as { mode?: unknown; changed?: unknown } | null;
    return {
      mode: isChatMode(row?.mode) ? row.mode : data.mode,
      changed: row?.changed === true,
    };
  },
};

/**
 * Slice 14.5: the company's working hours for phone alerts to people with no rota. An owner, never
 * through Lira (MLAL0). Audited as company.alert_hours_changed.
 */
export const setAlertHoursSpec: MutationSpec<typeof setAlertHoursSchema, null> = {
  area: "settings",
  schema: setAlertHoursSchema,
  roles: ["owner"],
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_alert_work_hours", {
      p_organisation_id: organisationId,
      p_from: data.from,
      p_to: data.to,
    });
    if (error?.code === "42501") {
      throw new MutationError("forbidden", "Only an owner can change these hours.");
    }
    if (error) {
      const plain = refusalText(error.code);
      if (plain) throw new MutationError("forbidden", plain);
      throw new Error(`Could not change the alert hours (${error.code})`);
    }
    return null;
  },
};

/** Those hours, "08:00", or null when they can't be read. */
export async function loadAlertHours(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<{ from: string; to: string } | null> {
  const { data, error } = await supabase
    .from("organisations")
    .select("alert_work_from, alert_work_to")
    .eq("id", organisationId)
    .maybeSingle();
  if (error) console.error("chat.alert_hours_read_failed:", errorSummary(new Error(error.code)));
  return data
    ? { from: data.alert_work_from.slice(0, 5), to: data.alert_work_to.slice(0, 5) }
    : null;
}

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

/**
 * Slice 14.3: the groups the app makes, kind by kind. The kinds given are on; the rest are off, and
 * turning one off ends everyone's place in its groups. Audited as company.chat_groups_changed.
 */
export const setCompanyChatGroupsSpec: MutationSpec<
  typeof setCompanyChatGroupsSchema,
  { changed: boolean }
> = {
  area: "settings",
  schema: setCompanyChatGroupsSchema,
  roles: ["owner"],
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("set_company_chat_groups", {
      p_organisation_id: organisationId,
      p_groups: data.groups,
    });
    if (error) refuse(error);
    return { changed: (saved as { changed?: unknown } | null)?.changed === true };
  },
};

const groupsSchema = z.partialRecord(z.enum(CHAT_GROUP_KINDS), z.enum(CHAT_GROUP_WRITERS));

/** The kinds of group that are on, read apart from the company as `loadChatMode` is. */
export async function loadChatGroups(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<ChatGroupKinds> {
  const { data, error } = await supabase
    .from("organisations")
    .select("chat_groups")
    .eq("id", organisationId)
    .maybeSingle();
  const read = error ? null : groupsSchema.safeParse(data?.chat_groups ?? {});
  if (read?.success) return read.data;
  console.error("chat.groups_read_failed:", errorSummary(new Error(error?.code ?? "shape")));
  return {};
}

export type ChatGroupsPreview = Partial<
  Record<ChatGroupKind, { groups: number; people: number; biggest: number; overLimit: number }>
>;

/** What each kind holds now, on or off, for the owner before they choose. Null when it can't be read. */
export async function loadChatGroupsPreview(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<ChatGroupsPreview | null> {
  const { data, error } = await supabase.rpc("chat_groups_preview", {
    p_organisation_id: organisationId,
  });
  if (error) {
    console.error("chat.groups_preview_failed:", errorSummary(new Error(error.code)));
    return null;
  }
  return Object.fromEntries(
    data.map((r) => [
      r.kind,
      { groups: r.groups, people: r.people, biggest: r.biggest, overLimit: r.over_limit },
    ]),
  );
}
