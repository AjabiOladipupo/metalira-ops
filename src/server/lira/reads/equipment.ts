import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { itemLabel } from "@/lib/equipment";
import { readStaffParts } from "@/server/identity/staff-parts";
import { loadRegister } from "@/server/people/equipment-data";
import type { Database } from "@/types/db";

/**
 * Lira's one read of the equipment register (slice 2.4), as the person asking reads it: names, what each
 * thing is called, its tag and the date. Never what it cost, a reason or what somebody wrote. There is no
 * card: handing something over is done with the thing in your hand.
 */
export const MAX_LISTED_EQUIPMENT = 30;

export const equipmentInput = z.object({
  which: z
    .enum(["held", "not_returned", "not_confirmed", "lost"])
    .optional()
    .describe(
      '"held" (default): what people have now. "not_returned": still with people who left. "not_confirmed": given, and the person hasn\'t said they received it. "lost": marked lost.',
    ),
  search: z
    .string()
    .trim()
    .max(80)
    .optional()
    .describe("A person's name or staff ID, a tag, or a kind such as laptop."),
});

const VIEWS = {
  held: "people",
  not_returned: "leavers",
  not_confirmed: "unconfirmed",
  lost: "lost",
} as const;

export interface EquipmentAnswer {
  which: keyof typeof VIEWS;
  total: number;
  equipment: {
    item: string;
    kind: string;
    howMany: number;
    person: string | null;
    staffId: string | null;
    since: string | null;
    leftOn: string | null;
    confirmed: boolean | null;
  }[];
  more: number;
  note?: string;
}

export async function loadEquipmentForLira(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  input: z.output<typeof equipmentInput>,
): Promise<EquipmentAnswer> {
  const which = input.which ?? "held";
  if (!(await readStaffParts(supabase, organisationId)).equipment) {
    return {
      which,
      total: 0,
      equipment: [],
      more: 0,
      note: "Equipment is switched off for the company. An owner or an admin turns it on in Settings, App and features.",
    };
  }
  const list = await loadRegister(supabase, organisationId, VIEWS[which], {
    q: input.search || null,
    limit: MAX_LISTED_EQUIPMENT,
  });
  const notes = [
    list.scope === "team" ? "Only this person's own team is listed." : null,
    list.total === 0 ? "Nothing found." : null,
  ].filter(Boolean);
  return {
    which,
    total: list.total,
    equipment: list.rows.map((r) => ({
      item: itemLabel(r),
      kind: r.kind,
      howMany: r.quantity || 1,
      person: r.worker,
      staffId: r.staff_id,
      since: r.since_on,
      leftOn: r.left_on,
      confirmed: r.worker_id === null ? null : r.answer === "received",
    })),
    more: Math.max(0, list.total - list.rows.length),
    ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
  };
}
