import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { isWorkerCategory } from "@/lib/staff-documents";
import {
  MAX_GROUP_NAME,
  MAX_GROUP_PLACES,
  MAX_GROUP_TITLES,
  hasRule,
  type PeopleGroup,
} from "@/lib/people-groups";
import { refusalText } from "@/lib/refusals";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

/**
 * Saved groups (slice 4.3a). Owner, super admin, admin and HR make them (owner answer 5); operations
 * managers may pick one. Writes go through `mutate()` with the signed-in person's client, so row-level
 * security and the table's guard apply, and its audit trigger logs before and after.
 *
 * For lists, letters, reports and reminders, "who is in the group" is `groupWorkerIds` here, or
 * `private.group_worker_ids` inside the database. Never read a group to decide pay, clock-in or access.
 */

type Client = SupabaseClient<Database>;

/** Who makes, changes and deletes groups. */
export const GROUP_MAKERS = ["owner", "super_admin", "admin", "hr"] as const;
/** Who may filter a list or send a letter by one. */
export const GROUP_READERS = [...GROUP_MAKERS, "ops_manager"] as const;

/** Whether a letter still reaches people who join this group, private ones included (yes or no). */
export async function groupLetterFollows(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  groupId: string,
): Promise<boolean> {
  const { data, error } = await supabase.rpc("group_letter_follows", {
    p_organisation_id: organisationId,
    p_group_id: groupId,
  });
  if (error) throw new Error(`Couldn't read the group's letters: ${error.message}`);
  return data === true;
}

/** The company's groups by name, as the caller may read them (none for other roles). */
export async function loadGroups(supabase: Client, organisationId: string): Promise<PeopleGroup[]> {
  const { data, error } = await supabase
    .from("people_groups")
    .select("id, name, site_ids, department_ids, job_titles, categories")
    .eq("organisation_id", organisationId)
    .order("name")
    .limit(100);
  if (error) throw new Error(`Could not read groups (${error.code})`);
  return (data ?? []).map((g) => ({
    id: g.id,
    name: g.name,
    siteIds: g.site_ids,
    departmentIds: g.department_ids,
    jobTitles: g.job_titles,
    categories: g.categories,
  }));
}

/**
 * The active people in a group now, within what the caller may read: the one helper for lists,
 * letters, reports and reminders. Empty for a group the caller can't read.
 */
export async function groupWorkerIds(
  supabase: Client,
  organisationId: string,
  groupId: string,
): Promise<string[]> {
  const { data, error } = await supabase.rpc("group_worker_ids", {
    p_organisation_id: organisationId,
    p_group_id: groupId,
  });
  if (error) throw new Error(`Could not read who is in the group (${error.code})`);
  return data ?? [];
}

const ids = z
  .array(z.uuid("Choose from the list."))
  .max(MAX_GROUP_PLACES, `Choose at most ${MAX_GROUP_PLACES}.`)
  .default([]);

export const saveGroupSchema = z
  .object({
    groupId: z.uuid().nullable().default(null),
    name: z
      .string("Give the group a name")
      .trim()
      .min(1, "Give the group a name")
      .max(MAX_GROUP_NAME, `Keep the name to ${MAX_GROUP_NAME} characters`),
    siteIds: ids,
    departmentIds: ids,
    jobTitles: z
      .array(z.string().trim().min(1).max(120))
      .max(MAX_GROUP_TITLES, `Choose at most ${MAX_GROUP_TITLES} job titles.`)
      .default([]),
    categories: z.array(z.string().refine(isWorkerCategory, "Choose from the list.")).default([]),
  })
  .refine(hasRule, { message: "Choose who is in the group.", path: ["rules"] });

export const deleteGroupSchema = z.object({ groupId: z.uuid("Choose the group.") });

function fromDbError(error: PostgrestError): never {
  if (error.code === "42501") {
    throw new MutationError("forbidden", "Your role can't make this change.");
  }
  if (error.code === "23505") {
    const message = "A group with this name already exists.";
    throw new MutationError("invalid", message, { name: message });
  }
  if (error.code === "23514") {
    const message = "Check the name: no ID, phone or account numbers, and no < or >.";
    throw new MutationError("invalid", message, { name: message });
  }
  // MLAR1: the People part is hidden or switched off, which a delete meets too.
  if (error.code.startsWith("MLGP") || error.code === "MLAR1") {
    const kind = error.code === "MLGP3" || error.code === "MLAR1" ? "forbidden" : "invalid";
    throw new MutationError(kind, refusalText(error.code) ?? error.message);
  }
  throw new Error(`Database refused the change (${error.code}): ${error.message}`);
}

const gone = () => new MutationError("invalid", "That group wasn't found.");

export const saveGroupSpec: MutationSpec<typeof saveGroupSchema, { id: string }> = {
  area: "people",
  module: "people",
  schema: saveGroupSchema,
  roles: GROUP_MAKERS,
  run: async ({ supabase, organisationId, data }) => {
    const row = {
      name: data.name,
      site_ids: data.siteIds,
      department_ids: data.departmentIds,
      job_titles: data.jobTitles,
      categories: data.categories as Database["public"]["Enums"]["worker_category"][],
    };
    const { data: saved, error } = data.groupId
      ? await supabase
          .from("people_groups")
          .update(row)
          .eq("organisation_id", organisationId)
          .eq("id", data.groupId)
          .select("id")
      : await supabase
          .from("people_groups")
          .insert({ ...row, organisation_id: organisationId })
          .select("id");
    if (error) fromDbError(error);
    const id = saved[0]?.id;
    if (!id) throw gone();
    return { id };
  },
};

export const deleteGroupSpec: MutationSpec<typeof deleteGroupSchema, { id: string }> = {
  area: "people",
  module: "people",
  schema: deleteGroupSchema,
  roles: GROUP_MAKERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: removed, error } = await supabase
      .from("people_groups")
      .delete()
      .eq("organisation_id", organisationId)
      .eq("id", data.groupId)
      .select("id");
    if (error) fromDbError(error);
    if (!removed[0]) throw gone();
    return { id: removed[0].id };
  },
};
