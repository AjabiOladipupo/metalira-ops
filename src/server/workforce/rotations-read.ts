import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { addDays } from "@/lib/dates";
import type { ManagerRole } from "@/lib/roles";
import { cycleSummary } from "@/lib/roster/rotation";
import type { Database } from "@/types/db";

import { loadRotationsBetween } from "./rotations";

/**
 * Lira's read `roster.rotations` (slice L2.19): who is on a rotation now or from a coming date.
 * Names, staff IDs, the pattern, the post and site, and the dates; nothing personal and no pay.
 * Read as the person (RLS: owner, admin, ops_manager, HR).
 */

type Client = SupabaseClient<Database>;

export const ROTATION_READERS: readonly ManagerRole[] = [
  "owner",
  "super_admin",
  "admin",
  "ops_manager",
  "hr",
];

export const rotationsReadInput = z.object({
  site: z
    .string()
    .max(200)
    .optional()
    .describe("Only rotations at a site whose name contains this, when the person named one."),
});

const MAX_ROWS = 50;

export async function loadRotationsRead(
  supabase: Client,
  organisationId: string,
  input: z.output<typeof rotationsReadInput>,
) {
  const { data: org } = await supabase
    .from("organisations")
    .select("timezone")
    .eq("id", organisationId)
    .maybeSingle();
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: org?.timezone ?? "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const byWorker = await loadRotationsBetween(
    supabase,
    organisationId,
    today,
    addDays(today, 3650),
  );
  const ids = [...byWorker.keys()];
  const names = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase
      .from("workers")
      .select("id, first_name, last_name, staff_id")
      .eq("organisation_id", organisationId)
      .in("id", ids.slice(i, i + 200));
    if (error) throw new Error(`Could not read workers (${error.code})`);
    for (const w of data ?? []) {
      const name = `${w.first_name} ${w.last_name}`.trim();
      names.set(w.id, w.staff_id ? `${name} (${w.staff_id})` : name);
    }
  }
  const site = input.site?.trim().toLowerCase() ?? "";
  const rows = [...byWorker.entries()]
    .flatMap(([workerId, versions]) =>
      versions
        .filter((v) => !site || v.siteName.toLowerCase().includes(site))
        .map((v) => ({
          name: names.get(workerId) ?? "An employee",
          pattern: v.patternName,
          cycle: cycleSummary(v.cycle),
          post: v.postName,
          nightPost: v.nightPostName,
          site: v.siteName,
          from: v.effectiveFrom,
          to: v.effectiveTo,
          cycleStarts: v.anchorDate,
        })),
    )
    .sort((a, b) => a.name.localeCompare(b.name) || a.from.localeCompare(b.from));
  return {
    today,
    count: rows.length,
    rotations: rows.slice(0, MAX_ROWS),
    more: Math.max(0, rows.length - MAX_ROWS),
    note: "Rotations add shifts only when someone applies them on Roster > Rotations or confirms Lira's card.",
  };
}
