import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { toKobo, type Kobo } from "@/lib/money";
import type { CompanyProjectTotals, ProjectTotals } from "@/lib/project-dashboard";
import type { Database } from "@/types/db";

/**
 * Slice 13.13: every project's budget, actual cost, targets off track and task counts in one read
 * (public.project_totals, migration 20270104100000), as the signed-in person. The money is
 * project_budget's own, part by part; a part the person doesn't see is null.
 */

const obj = (v: unknown) =>
  (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
const num = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0) || 0);
const kobo = (v: unknown): Kobo | null => (typeof v === "string" ? toKobo(v) : null);

/** Parses `project_totals`'s JSON. Pure; exported for tests. */
export function toProjectTotals(data: unknown): CompanyProjectTotals {
  const root = obj(data);
  const seen = obj(root.seen);
  const projects = new Map<string, ProjectTotals>();
  for (const item of Array.isArray(root.projects) ? root.projects : []) {
    const r = obj(item);
    const t = obj(r.tasks);
    projects.set(String(r.project_id), {
      budgetKobo: kobo(r.budget_kobo) ?? 0n,
      budgetLines: num(r.budget_lines),
      budgetWaiting: num(r.budget_waiting),
      costsKobo: kobo(r.costs_kobo),
      materialsKobo: kobo(r.materials_kobo),
      labourKobo: kobo(r.labour_kobo),
      labourMinutesWaiting: num(r.labour_minutes_waiting),
      targetsOffTrack: num(r.targets_off_track),
      tasks: {
        todo: num(t.todo),
        in_progress: num(t.in_progress),
        blocked: num(t.blocked),
        done: num(t.done),
        overdue: num(t.overdue),
        nextDue: typeof t.next_due === "string" ? t.next_due : null,
        mine: t.mine === true,
      },
    });
  }
  return {
    seen: {
      costs: seen.costs === true,
      materials: seen.materials === true,
      labour: seen.labour === true,
    },
    projects,
  };
}

export async function loadProjectTotals(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<CompanyProjectTotals> {
  const started = performance.now();
  const { data, error } = await supabase.rpc("project_totals", {
    p_organisation_id: organisationId,
  });
  // How long it took, and nothing about whose company it is (docs/PHASE_13.md, 13.13 follow-up).
  console.info("projects dashboard: totals read", { ms: Math.round(performance.now() - started) });
  if (error) throw new Error(`Could not read the projects' totals (${error.code})`);
  return toProjectTotals(data);
}
