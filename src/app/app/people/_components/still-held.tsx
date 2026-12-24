import type { SupabaseClient } from "@supabase/supabase-js";

import { getStaffParts } from "@/server/identity/staff-parts";
import { loadHeldBy } from "@/server/people/equipment-data";
import type { Database } from "@/types/db";

import { StillHeldNote } from "./equipment-parts";

/**
 * What these people still hold from the equipment register (slice 2.4), on the leaving screens and the
 * final-pay run. Nothing shows when nobody holds anything, or while Equipment is off or hidden.
 */
export async function StillHeld({
  supabase,
  organisationId,
  people,
}: {
  supabase: SupabaseClient<Database>;
  organisationId: string;
  /** With a name when there is more than one to tell apart. */
  people: readonly { id: string; name?: string }[];
}) {
  if (people.length === 0 || !(await getStaffParts(organisationId)).equipment) return null;
  const held = await loadHeldBy(
    supabase,
    organisationId,
    people.map((p) => p.id),
  );
  return (
    <StillHeldNote
      people={people.flatMap((p) => {
        const items = held.get(p.id);
        return items ? [{ name: p.name, items }] : [];
      })}
    />
  );
}
