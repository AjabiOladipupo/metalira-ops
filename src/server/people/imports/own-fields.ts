import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { OwnField } from "@/lib/own-fields";
import type { Database } from "@/types/db";

import type { ImportResult } from "../import/types";
import { checkOwnFieldRows } from "../own-fields";

type Checked = Extract<ImportResult, { ok: true }>;

/**
 * The company's own fields in the people import (slice 2.5). The database checks each answer (the
 * same dry run every form and file goes through). One it can't keep never holds the person back: they
 * import without it, the row says so and is listed for attention, and what was typed is dropped here,
 * so a NIN put in a wrong column is never stored.
 */
export async function checkOwnFields(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  result: Checked,
  fields: readonly Pick<OwnField, "id" | "name">[],
): Promise<void> {
  const nameOf = new Map(fields.map((f) => [f.id, f.name]));
  for (const row of result.rows) {
    for (const id of Object.keys(row.own)) {
      if (nameOf.has(id)) continue;
      delete row.own[id];
      row.ownSkipped[id] = "One of your own fields is no longer used, so its answer was left out.";
    }
  }
  const filled = result.rows.filter((row) => Object.keys(row.own).length > 0);
  if (filled.length > 0) {
    const check = await checkOwnFieldRows(
      supabase,
      organisationId,
      filled.map((row) => ({ worker_id: null, values: row.own })),
    );
    for (const problem of check.problems) {
      const row = filled[problem.row - 1]!;
      delete row.own[problem.field_id];
      row.ownSkipped[problem.field_id] =
        `${nameOf.get(problem.field_id)} left out. ${problem.message}`;
    }
  }
  for (const row of result.rows) {
    const skipped = Object.values(row.ownSkipped);
    if (skipped.length === 0) continue;
    for (const message of skipped) {
      row.warnings.push({
        code: "own_field_skipped",
        column: null,
        message,
        attention: true,
        appliedFix: null,
      });
    }
    if (row.status === "ready") {
      row.status = "warning";
      result.summary.ready -= 1;
      result.summary.needFixing += 1;
    }
  }
  result.attention = result.rows.filter((row) => row.status !== "ready");
}
