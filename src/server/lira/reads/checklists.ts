import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { CHECKLIST_KINDS, whoseTask } from "@/lib/checklists";
import { readStaffParts } from "@/server/identity/staff-parts";
import type { Database } from "@/types/db";

/**
 * Lira's one read of checklists (slice 2.3): what is left for people joining and leaving, by name, as the
 * person asking may see it. The database leaves out what they may not know of (contracts, final pay, bank
 * details, restricted papers) and their own list. No note, no figure and never why somebody left.
 */
export const MAX_LISTED_PEOPLE = 20;
const CHECKLISTS_OFF =
  "Checklists is switched off for the company. An owner or an admin turns it on in Settings, App and features.";

export const checklistsLeftInput = z.object({
  person: z.string().max(80).optional().describe("Only this person, by name. Default: everybody."),
  kind: z.enum(CHECKLIST_KINDS).optional().describe("Only people joining, or only people leaving."),
  late: z.boolean().optional().describe("Only tasks past their date."),
});

const leftSchema = z.object({
  people: z.number(),
  tasks: z.number(),
  rows: z.array(
    z.object({
      worker_id: z.uuid(),
      person: z.string(),
      staff_id: z.string(),
      kind: z.enum(CHECKLIST_KINDS),
      counts_from: z.string(),
      left: z.array(
        z.object({
          id: z.uuid(),
          task: z.string(),
          due_on: z.string(),
          late: z.boolean(),
          who: z.enum(["person", "manager", "line_manager", "hr", "owner", "nobody"]),
          who_name: z.string().nullable(),
          by_hand: z.boolean(),
          can_tick: z.boolean(),
          can_skip: z.boolean(),
        }),
      ),
    }),
  ),
});
export type ChecklistsLeft = z.output<typeof leftSchema>;

/** Open tasks by person, or a sentence when the part is off. */
export async function selectChecklistsLeft(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  input: { person?: string; kind?: string; late?: boolean; limit?: number },
): Promise<ChecklistsLeft | string> {
  if (!(await readStaffParts(supabase, organisationId)).checklists) return CHECKLISTS_OFF;
  const { data, error } = await supabase.rpc("checklists_left", {
    p_organisation_id: organisationId,
    p_name: input.person,
    p_kind: input.kind,
    p_late: input.late ?? false,
    p_limit: input.limit ?? MAX_LISTED_PEOPLE,
  });
  if (error) throw new Error(`Could not read what is left to do (${error.code})`);
  return leftSchema.parse(data);
}

export interface ChecklistsLeftAnswer {
  people: number;
  tasks: number;
  list: {
    name: string;
    staffId: string;
    joiningOrLeaving: "joining" | "leaving";
    startDateOrLastDay: string;
    left: { task: string; due: string; late: boolean; whose: string; appTicksIt: boolean }[];
  }[];
  more: number;
  note?: string;
}

export async function loadChecklistsLeftForLira(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  input: z.output<typeof checklistsLeftInput>,
): Promise<ChecklistsLeftAnswer> {
  const found = await selectChecklistsLeft(supabase, organisationId, input);
  if (typeof found === "string") return { people: 0, tasks: 0, list: [], more: 0, note: found };
  return {
    people: found.people,
    tasks: found.tasks,
    list: found.rows.map((r) => ({
      name: r.person,
      staffId: r.staff_id,
      joiningOrLeaving: r.kind === "joiner" ? "joining" : "leaving",
      startDateOrLastDay: r.counts_from,
      left: r.left.map((t) => ({
        task: t.task,
        due: t.due_on,
        late: t.late,
        whose: whoseTask({ who: t.who, who_name: t.who_name, was_name: null }),
        appTicksIt: !t.by_hand,
      })),
    })),
    more: Math.max(0, found.people - found.rows.length),
    ...(found.people === 0 ? { note: "Nothing is left that you can see." } : {}),
  };
}
