import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { toKobo, type Kobo } from "@/lib/money";
import { addMonths, monthsBetween, parseMonthParam, type Month } from "@/lib/revenue/costs";
import { costPoolParts } from "@/lib/revenue/margins";
import {
  OVERHEAD_BASES,
  OVERHEAD_WRITERS,
  allocateOverhead,
  type OverheadBasis,
  type OverheadMonth,
  type OverheadRule,
  type BasisShown,
  type PoolPart,
  type SiteBasis,
} from "@/lib/revenue/overhead";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { costLinesInput, loadCostLines } from "./costs";
import { loadLabourCost } from "./labour-cost";
import { loadMaterialMovements, loadOfficeSiteIds } from "./material-movements";

/**
 * Slice 7.3: overhead allocation (docs/PHASE_7.md "What 7.3 built"; migration
 * 20261210130000_overhead_rules.sql).
 *
 * - Rules: `set_overhead_rule` through `mutate()` (OVERHEAD_WRITERS, the Revenue area, Zod); the
 *   row is audited by the database's trigger. Read under RLS.
 * - Shares, worked out on read for 1 to 12 months: the pool is 7.1's cost lines tagged overhead
 *   (when the reader's role shows Costs) plus office labour from 7.0's `labour_cost_lines`
 *   (bucket `office`, owner question 7) when the reader sees pay with Payroll shown; otherwise
 *   that part is left out and the result says so (`costsShown`, `labourShown`). Costs tagged to
 *   an office and stock issued to one are overhead too (7.7 review M1), the stock only when the
 *   role shows Stores (`materialsShown`). The basis per
 *   site and month comes from `overhead_basis`; the sharing is src/lib/revenue/overhead.ts.
 */

type Client = SupabaseClient<Database>;

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

export function fromOverheadDbError(error: { code: string; message: string }): never {
  if (/^MLOH[1-3]$/.test(error.code) || error.code === "22023") {
    throw new MutationError("invalid", error.message);
  }
  if (error.code === "MLAR1") throw new MutationError("forbidden", error.message);
  if (error.code === "42501") {
    throw new MutationError(
      "forbidden",
      "Only an owner, a super admin or Finance changes how overhead is shared.",
    );
  }
  if (error.code === "23P01" || error.code === "23505") {
    throw new MutationError("invalid", "A version of this rule already covers that month.");
  }
  throw new Error(`Overhead write failed (${error.code})`);
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);

export const setOverheadRuleSchema = z.object({
  categoryId: z.preprocess(blankToNull, z.uuid().nullable().default(null)),
  basis: z.enum(OVERHEAD_BASES, { message: "Choose approved hours, headcount or revenue." }),
  fromMonth: z
    .string()
    .trim()
    .transform((v, ctx): Month => {
      const month = parseMonthParam(v);
      if (!month) {
        ctx.addIssue({ code: "custom", message: "Choose a month like 2026-12." });
        return z.NEVER;
      }
      return month;
    }),
});

export const setOverheadRuleSpec: MutationSpec<typeof setOverheadRuleSchema, { id: string }> = {
  area: "revenue",
  schema: setOverheadRuleSchema,
  roles: OVERHEAD_WRITERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("set_overhead_rule", {
      p_organisation_id: organisationId,
      p_basis: data.basis,
      p_effective_from: data.fromMonth,
      ...(data.categoryId === null ? {} : { p_category_id: data.categoryId }),
    });
    if (error) fromOverheadDbError(error);
    return { id: String((saved as { id?: string } | null)?.id ?? "") };
  },
};

export async function loadOverheadRules(
  supabase: Client,
  organisationId: string,
): Promise<OverheadRule[]> {
  const { data, error } = await supabase
    .from("overhead_rules")
    .select("id, category_id, basis, effective_from, effective_to")
    .eq("organisation_id", organisationId)
    .order("effective_from", { ascending: false })
    .limit(1000);
  if (error) throw new Error(`Could not read overhead rules (${error.code})`);
  return (data ?? []).map((r) => ({
    id: r.id,
    categoryId: r.category_id,
    basis: r.basis as OverheadBasis,
    effectiveFrom: r.effective_from,
    effectiveTo: r.effective_to,
  }));
}

// ---------------------------------------------------------------------------
// Shares
// ---------------------------------------------------------------------------

export const overheadInput = costLinesInput;

const basisRow = z.object({
  month: z.string().regex(/^\d{4}-\d{2}-01$/),
  siteId: z.uuid(),
  approvedMinutes: z.number().int().nonnegative().nullable(),
  headcount: z.number().int().nonnegative().nullable(),
  revenueKobo: z
    .string()
    .regex(/^-?\d+$/)
    .nullable(),
});

const basisResult = z.object({
  hoursShown: z.boolean(),
  revenueShown: z.boolean(),
  rows: z.array(basisRow),
});

export async function loadOverheadBasis(
  supabase: Client,
  organisationId: string,
  from: Month,
  to: Month,
): Promise<{ shown: BasisShown; rows: SiteBasis[] }> {
  const { data, error } = await supabase.rpc("overhead_basis", {
    p_organisation_id: organisationId,
    p_from: from,
    p_to: to,
  });
  if (error) {
    if (error.code === "42501" || error.code === "MLAR1") {
      throw new MutationError("forbidden", "Your role can't read overhead.");
    }
    throw new Error(`Could not read the overhead basis (${error.code})`);
  }
  const parsed = basisResult.parse(data);
  return {
    shown: { hours: parsed.hoursShown, revenue: parsed.revenueShown },
    rows: parsed.rows.map((r) => ({
      ...r,
      revenueKobo: r.revenueKobo === null ? null : toKobo(r.revenueKobo),
    })),
  };
}

export interface OverheadResult {
  fromMonth: Month;
  toMonth: Month;
  months: OverheadMonth[];
  rules: OverheadRule[];
  /** False when the reader's role hides Costs: logged overhead costs are left out. */
  costsShown: boolean;
  /** False when the reader doesn't see pay: office labour is left out ("not shown"). */
  labourShown: boolean;
  /** False when the reader's role hides Stores (or Costs): stock issued to offices is left out. */
  materialsShown: boolean;
  /** Which bases the reader may see (review M1): a hidden basis's shares are "not shown". */
  basisShown: BasisShown;
  /** Office or other workers whose open period the engine couldn't price (labour may be short). */
  unpricedWorkers: number;
}

/** Whole months `from`..`to` (1 to 12), in order. */
export function monthList(from: Month, to: Month): Month[] {
  return Array.from({ length: monthsBetween(from, to) }, (_, i) => addMonths(from, i));
}

function lastDay(month: Month): string {
  const next = new Date(`${addMonths(month, 1)}T00:00:00Z`);
  next.setUTCDate(0);
  return next.toISOString().slice(0, 10);
}

export async function loadOverhead(
  supabase: Client,
  organisationId: string,
  input: z.output<typeof overheadInput>,
  seen: { costs: boolean; pay: boolean; materials: boolean },
): Promise<OverheadResult> {
  const { from, to } = input;
  // 7.7 review L4: stock is valued at cost, so it is left out for a role that hides Costs.
  const materialsSeen = seen.costs && seen.materials;
  const [rules, basis, costs, labour, movements, officeSiteIds] = await Promise.all([
    loadOverheadRules(supabase, organisationId),
    loadOverheadBasis(supabase, organisationId, from, to),
    seen.costs ? loadCostLines(supabase, organisationId, { from, to }) : null,
    seen.pay ? loadLabourCost(supabase, organisationId, { from, to: lastDay(to) }) : null,
    materialsSeen ? loadMaterialMovements(supabase, organisationId, from, to) : null,
    seen.costs ? loadOfficeSiteIds(supabase, organisationId) : new Set<string>(),
  ]);
  const reversed = new Set(
    (costs?.entries ?? []).flatMap((e) => (e.reversesId ? [e.reversesId] : [])),
  );
  // Overhead costs, costs and stock at offices (7.7 review M1), then office pay.
  const parts: PoolPart[] = costPoolParts(
    costs?.lines ?? [],
    movements ?? [],
    reversed,
    officeSiteIds,
  );
  for (const line of labour?.lines ?? []) {
    if (line.bucket !== "office") continue;
    parts.push({
      month: line.month,
      source: "office_labour",
      categoryId: null,
      amountKobo: line.costKobo,
    });
  }
  return {
    fromMonth: from,
    toMonth: to,
    months: allocateOverhead(monthList(from, to), parts, basis.rows, rules, basis.shown),
    rules,
    costsShown: costs !== null,
    labourShown: labour !== null,
    materialsShown: movements !== null,
    basisShown: basis.shown,
    unpricedWorkers: new Set((labour?.unpriced ?? []).map((u) => u.workerId)).size,
  };
}

const str = (k: Kobo) => k.toString();

/** For the registry's read: kobo as digit strings. */
export function overheadForRead(result: OverheadResult) {
  return {
    ...result,
    months: result.months.map((m) => ({
      ...m,
      costKobo: str(m.costKobo),
      officeLabourKobo: result.labourShown ? str(m.officeLabourKobo) : null,
      poolKobo: str(m.poolKobo),
      unallocatedKobo: str(m.unallocatedKobo),
      notShownKobo: str(m.notShownKobo),
      pools: m.pools.map((p) => ({ ...p, amountKobo: str(p.amountKobo) })),
      sites: m.sites.map((s) => ({
        ...s,
        revenueKobo: s.revenueKobo === null ? null : str(s.revenueKobo),
        amountKobo: s.amountKobo === null ? null : str(s.amountKobo),
      })),
    })),
  };
}
