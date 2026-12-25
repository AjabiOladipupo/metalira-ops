import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { isPensionColumn, PENSION_COLUMNS } from "@/lib/payroll/pension-layout";
import { normalisePfa } from "@/lib/payroll/statutory";
import { refusalText } from "@/lib/refusals";
import type { Role } from "@/lib/roles";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { readAllById } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

import type { PensionLayout } from "./schedules/render";

/**
 * Slice 3.8: a company's own column order for one pension fund administrator's schedule. Display
 * settings only: the workers and amounts in the file are the same whatever the layout.
 */
type Client = SupabaseClient<Database>;

export const PENSION_LAYOUT_ROLES: readonly Role[] = ["owner", "super_admin", "hr", "finance"];

export async function readPensionLayout(
  supabase: Client,
  organisationId: string,
  pfaKey: string | null,
): Promise<PensionLayout | null> {
  if (!pfaKey) return null;
  const { data, error } = await supabase
    .from("pension_file_layouts")
    .select("columns, totals_row")
    .eq("organisation_id", organisationId)
    .eq("pfa_key", pfaKey)
    .maybeSingle();
  // Never fall back quietly: a company that set columns must not get the other file.
  if (error) throw new Error(`Could not read the pension file's columns (${error.code})`);
  return data
    ? { columns: data.columns.filter(isPensionColumn), totalsRow: data.totals_row }
    : null;
}

export interface PensionAuthority {
  key: string;
  name: string;
  layout: PensionLayout | null;
}

/** Every PFA the company's people or layouts name. */
export async function loadPensionAuthorities(
  supabase: Client,
  organisationId: string,
): Promise<PensionAuthority[]> {
  const [layouts, workers] = await Promise.all([
    supabase
      .from("pension_file_layouts")
      .select("pfa_key, pfa_name, columns, totals_row")
      .eq("organisation_id", organisationId),
    readAllById(() =>
      supabase
        .from("workers")
        .select("id, pfa_name")
        .eq("organisation_id", organisationId)
        .not("pfa_name", "is", null),
    ),
  ]);
  if (layouts.error) throw new Error(`Could not read the layouts (${layouts.error.code})`);
  if (workers.error) throw new Error(`Could not read the employees (${workers.error.code})`);
  const found = new Map<string, PensionAuthority>();
  for (const l of layouts.data ?? []) {
    found.set(l.pfa_key, {
      key: l.pfa_key,
      name: l.pfa_name,
      layout: { columns: l.columns.filter(isPensionColumn), totalsRow: l.totals_row },
    });
  }
  const spellings = (workers.data ?? []).map((w) => (w as { pfa_name: string }).pfa_name).sort();
  for (const spelled of spellings) {
    const key = normalisePfa(spelled);
    if (key && !found.has(key)) {
      found.set(key, { key, name: spelled.trim().replace(/\s+/g, " "), layout: null });
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export const savePensionLayoutSchema = z.object({
  pfaName: z.string().trim().min(1, "Choose a pension fund administrator.").max(200),
  /** Null: back to the standard file. */
  columns: z
    .array(z.enum(PENSION_COLUMNS))
    .min(1, "Choose at least one column.")
    .refine((c) => new Set(c).size === c.length, "Each column can be in the file once.")
    .nullable(),
  totalsRow: z.boolean(),
});

export const savePensionLayoutSpec: MutationSpec<typeof savePensionLayoutSchema, null> = {
  area: "payroll",
  module: "payroll",
  schema: savePensionLayoutSchema,
  roles: PENSION_LAYOUT_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("save_pension_file_layout", {
      p_organisation_id: organisationId,
      p_pfa_name: data.pfaName,
      p_columns: data.columns as unknown as string[],
      p_totals_row: data.totalsRow,
    });
    if (error) {
      if (["42501", "MLAR1", "MLPF0"].includes(error.code)) {
        throw new MutationError("forbidden", error.message);
      }
      if (error.code === "22023") throw new MutationError("invalid", error.message);
      const plain = refusalText(error.code);
      if (plain) throw new MutationError("invalid", plain, {}, { cause: error });
      throw new Error(`Database refused the change (${error.code})`);
    }
    return null;
  },
};
