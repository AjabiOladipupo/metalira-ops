import type pg from "pg";
import { expect } from "vitest";

import { spendOf } from "@/lib/project-dashboard";
import { toProjectBudget } from "@/server/projects/budget";
import { toProjectTotals } from "@/server/projects/totals";

import type { Client } from "./supabase";

/**
 * Slice 13.13: `project_totals` answers for every project at once what `project_budget` answers
 * for one. Reads both as the same person and compares every figure of every project, including
 * the parts the person doesn't see. Returns how many projects were compared.
 */
export async function expectTotalsMatchBudgets(
  client: Client,
  db: pg.Client,
  organisationId: string,
): Promise<number> {
  const { data, error } = await client.rpc("project_totals", { p_organisation_id: organisationId });
  expect(error).toBeNull();
  const raw = data as { projects: { project_id: string; labour_minutes: number }[] };
  const totals = toProjectTotals(data);
  const { rows } = await db.query<{ id: string }>(
    "select id::text from public.projects where organisation_id = $1",
    [organisationId],
  );
  expect([...totals.projects.keys()].sort()).toEqual(rows.map((r) => r.id).sort());
  for (const { id } of rows) {
    const one = await client.rpc("project_budget", {
      p_organisation_id: organisationId,
      p_project_id: id,
    });
    expect(one.error).toBeNull();
    const b = toProjectBudget(one.data);
    const t = totals.projects.get(id)!;
    expect(totals.seen).toEqual(b.seen);
    expect({
      budget: t.budgetKobo,
      lines: t.budgetLines,
      waiting: t.budgetWaiting,
      costs: t.costsKobo,
      materials: t.materialsKobo,
      labour: t.labourKobo,
      minutes: raw.projects.find((p) => p.project_id === id)!.labour_minutes,
      minutesWaiting: t.labourMinutesWaiting,
      spend: spendOf(t),
    }).toEqual({
      budget: b.totals.budgetKobo,
      lines: b.lines.length,
      waiting: b.waiting.length,
      costs: b.actual.costsKobo,
      materials: b.actual.materialsKobo,
      labour: b.actual.labourKobo,
      minutes: b.actual.labourMinutes,
      minutesWaiting: b.actual.labourMinutesWaiting,
      spend: b.totals.actualKobo,
    });
  }
  return rows.length;
}
