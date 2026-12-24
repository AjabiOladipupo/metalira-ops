import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { readStaffParts } from "@/server/identity/staff-parts";
import type { Database } from "@/types/db";

/**
 * Lira's one read of letters (slice 2.2a): who hasn't signed or read a letter yet, by name, with the
 * letter's name and its date, as the person asking may know of it. The database leaves a private letter out
 * for anybody but owners, super admins and HR. Never what a letter says, never pay, never why somebody
 * doesn't agree. Lira writes, sends, opens, signs and withdraws nothing: the database refuses it.
 */
export const MAX_LISTED_LETTERS = 30;
const LETTERS_OFF =
  "Letters is switched off for the company. An owner or an admin turns it on in Settings, App and features.";

export const unansweredInput = z.object({
  letter: z
    .string()
    .max(80)
    .optional()
    .describe("Only letters with this in their name. Default: every letter."),
  late: z.boolean().optional().describe("Only those past the date to answer by."),
});

const rowsSchema = z.object({
  total: z.number(),
  people: z.number(),
  rows: z.array(
    z.object({
      id: z.uuid(),
      worker_id: z.uuid(),
      person: z.string(),
      staff_id: z.string().nullable(),
      letter: z.string(),
      kind: z.enum(["sign", "confirm"]),
      due_on: z.string().nullable(),
      sent_at: z.string(),
      late: z.boolean(),
      can_remind: z.boolean(),
    }),
  ),
});
export type UnansweredLetters = z.output<typeof rowsSchema>;

/** Letters waiting for an answer, or a sentence when the part is off. */
export async function selectUnanswered(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  input: { letter?: string; late?: boolean; limit?: number },
): Promise<UnansweredLetters | string> {
  if (!(await readStaffParts(supabase, organisationId)).letters) return LETTERS_OFF;
  const { data, error } = await supabase.rpc("unanswered_letters", {
    p_organisation_id: organisationId,
    p_name: input.letter,
    p_late: input.late ?? false,
    p_limit: input.limit ?? MAX_LISTED_LETTERS,
  });
  if (error) throw new Error(`Could not read who hasn't answered (${error.code})`);
  return rowsSchema.parse(data);
}

export interface UnansweredAnswer {
  total: number;
  people: {
    name: string;
    staffId: string | null;
    letter: string;
    toDo: "sign" | "read";
    answerBy: string | null;
    late: boolean;
  }[];
  more: number;
  note?: string;
}

export async function loadUnansweredForLira(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  input: z.output<typeof unansweredInput>,
): Promise<UnansweredAnswer> {
  const found = await selectUnanswered(supabase, organisationId, input);
  if (typeof found === "string") return { total: 0, people: [], more: 0, note: found };
  return {
    total: found.total,
    people: found.rows.map((r) => ({
      name: r.person,
      staffId: r.staff_id,
      letter: r.letter,
      toDo: r.kind === "sign" ? "sign" : "read",
      answerBy: r.due_on,
      late: r.late,
    })),
    more: Math.max(0, found.total - found.rows.length),
    ...(found.total === 0 ? { note: "Nobody has a letter waiting that you can see." } : {}),
  };
}
