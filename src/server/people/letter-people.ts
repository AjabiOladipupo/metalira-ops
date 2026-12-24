import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { readAllPages } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

export interface LetterPerson {
  id: string;
  name: string;
  staffId: string;
  departmentId: string | null;
}

/** Everybody who works here now, by name, for choosing who a letter goes to. Read in pages. */
export async function loadLetterPeople(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<LetterPerson[]> {
  const { data, error } = await readAllPages(
    (after, limit) => {
      let query = supabase
        .from("workers")
        .select("id, first_name, last_name, staff_id, department_id")
        .eq("organisation_id", organisationId)
        .eq("status", "active")
        .order("id")
        .limit(limit);
      if (after) query = query.gt("id", after);
      return query;
    },
    (w) => w.id,
  );
  if (error) throw new Error(`Could not read people (${error.code})`);
  return data
    .map((w) => ({
      id: w.id,
      name: `${w.first_name} ${w.last_name}`.trim(),
      staffId: w.staff_id,
      departmentId: w.department_id,
      sort: `${w.last_name} ${w.first_name}`.toLowerCase(),
    }))
    .sort((a, b) => a.sort.localeCompare(b.sort) || a.id.localeCompare(b.id))
    .map(({ sort: _sort, ...p }) => p);
}
