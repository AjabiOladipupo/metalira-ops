import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { cache } from "react";
import { z } from "zod";

import {
  CHECKLISTS_PAGE_SIZE,
  checklistSettingsSchema,
  checklistsPageSchema,
  myChecklistSchema,
  personChecklistsSchema,
  type ChecklistKind,
  type ChecklistListId,
  type ChecklistSettings,
  type ChecklistsPage,
  type MyChecklistTask,
  type PersonChecklists,
} from "@/lib/checklists";
import { createServerSupabase } from "@/lib/supabase/server";
import type { Database } from "@/types/db";

/** Reads for checklists (slice 2.3), always with the person's own client: the database leaves out what a viewer may not know of. */
type Client = SupabaseClient<Database>;

export async function loadChecklistsPage(
  supabase: Client,
  organisationId: string,
  list: ChecklistListId,
  filter: { kind?: ChecklistKind | null; q?: string; page?: number } = {},
): Promise<ChecklistsPage> {
  const { data, error } = await supabase.rpc("checklists_page", {
    p_organisation_id: organisationId,
    p_list: list,
    p_kind: filter.kind ?? undefined,
    p_q: filter.q || undefined,
    p_limit: CHECKLISTS_PAGE_SIZE,
    p_offset: ((filter.page ?? 1) - 1) * CHECKLISTS_PAGE_SIZE,
  });
  if (error) throw new Error(`Could not read the checklists (${error.code})`);
  return checklistsPageSchema.parse(data);
}

export async function loadPersonChecklists(
  supabase: Client,
  organisationId: string,
  workerId: string,
): Promise<PersonChecklists> {
  const { data, error } = await supabase.rpc("person_checklists", {
    p_organisation_id: organisationId,
    p_worker_id: workerId,
  });
  if (error) throw new Error(`Could not read their checklists (${error.code})`);
  return personChecklistsSchema.parse(data);
}

export async function loadChecklistSettings(
  supabase: Client,
  organisationId: string,
): Promise<ChecklistSettings> {
  const { data, error } = await supabase.rpc("checklist_settings", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read the lists (${error.code})`);
  return checklistSettingsSchema.parse(data);
}

const countsSchema = z.object({ tasks: z.number(), people: z.number() });

/** For Home: this manager's own tasks past their date, and for how many people. */
export async function loadChecklistCounts(
  supabase: Client,
  organisationId: string,
): Promise<{ tasks: number; people: number }> {
  const { data, error } = await supabase.rpc("checklist_counts", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not count checklist tasks (${error.code})`);
  return countsSchema.parse(data);
}

/** Open leaver tasks for each of these people, but final pay itself. For a note: it holds nothing up. */
export async function loadLeaverTasksOpen(
  supabase: Client,
  organisationId: string,
  workerIds: readonly string[],
): Promise<Map<string, number>> {
  const open = new Map<string, number>();
  for (let i = 0; i < workerIds.length; i += 500) {
    const { data, error } = await supabase.rpc("leaver_tasks_open", {
      p_organisation_id: organisationId,
      p_worker_ids: workerIds.slice(i, i + 500),
    });
    if (error) throw new Error(`Could not count leaver tasks (${error.code})`);
    for (const r of z.array(z.object({ worker_id: z.uuid(), open: z.number() })).parse(data)) {
      open.set(r.worker_id, r.open);
    }
  }
  return open;
}

/** One's own tasks. Null while Checklists is off. */
export async function loadMyChecklist(
  supabase: Client,
  organisationId: string,
): Promise<MyChecklistTask[] | null> {
  const { data, error } = await supabase.rpc("my_checklist", { p_organisation_id: organisationId });
  if (error?.code === "MLAR1") return null;
  if (error) throw new Error(`Could not read your tasks (${error.code})`);
  return myChecklistSchema.parse(data);
}

/** For the menu: whether a linked manager has tasks of their own on an open list. Once per request. */
export const hasOwnChecklist = cache(async (organisationId: string): Promise<boolean> => {
  try {
    const mine = await loadMyChecklist(await createServerSupabase(), organisationId);
    return (mine?.length ?? 0) > 0;
  } catch {
    return false;
  }
});
