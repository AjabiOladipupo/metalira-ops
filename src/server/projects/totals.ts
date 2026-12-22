import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { toKobo, type Kobo } from "@/lib/money";
import type {
  CompanyProjectTotals,
  CompanyProjectWork,
  ProjectTotals,
  ProjectWork,
} from "@/lib/project-dashboard";
import type { Database } from "@/types/db";

/**
 * Slice 13.13: two reads as the signed-in person (migration 20270104100000), each for every project at
 * once. `project_totals`: budget and actual cost, project_budget's own part by part; a part the
 * person doesn't see is null. `project_task_totals`: task counts and targets off track.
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
    projects.set(String(r.project_id), {
      budgetKobo: kobo(r.budget_kobo) ?? 0n,
      budgetLines: num(r.budget_lines),
      budgetWaiting: num(r.budget_waiting),
      costsKobo: kobo(r.costs_kobo),
      materialsKobo: kobo(r.materials_kobo),
      labourKobo: kobo(r.labour_kobo),
      labourMinutesWaiting: num(r.labour_minutes_waiting),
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

/** Parses `project_task_totals`'s JSON. Pure; exported for tests. */
export function toProjectWork(data: unknown): CompanyProjectWork {
  const projects = new Map<string, ProjectWork>();
  const rows = obj(data).projects;
  for (const item of Array.isArray(rows) ? rows : []) {
    const r = obj(item);
    const t = obj(r.tasks);
    projects.set(String(r.project_id), {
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
  return projects;
}

export async function loadProjectWork(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<CompanyProjectWork> {
  const { data, error } = await supabase.rpc("project_task_totals", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read the projects' tasks (${error.code})`);
  return toProjectWork(data);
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
