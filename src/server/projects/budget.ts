import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { parseNairaToKobo, toKobo, type Kobo } from "@/lib/money";
import { PERSONAL_NUMBER_MESSAGE, hasPersonalNumber } from "@/lib/personal-number";
import {
  MAX_BUDGET_KOBO,
  isBudgetCategory,
  type BudgetCategory,
  type BudgetLineVersion,
} from "@/lib/project-budget";
import { PROJECT_RUNNERS } from "@/lib/projects";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

/**
 * Slice 8.4: budget and costing (docs/PHASE_8.md "What 8.4 built"; migration
 * 20261211140000_project_budget.sql).
 *
 * - Budget lines are entered by a person only: labour, materials or a 7.1 cost category, an
 *   optional phase, a description and an amount in kobo. Insert-only versions: a change is the
 *   line's next version with a reason, a removal its last version (`save_project_budget_line`,
 *   `remove_project_budget_line`). Every write goes through `mutate()` (PROJECT_RUNNERS, the
 *   Projects area, Zod); rows are audited by the database's row trigger. Registered with
 *   `agent: false`: Lira never sets budgets or amounts.
 * - One definer read, `project_budget`, for project readers (runners and Finance): the lines in
 *   force, their history and the actuals tagged to the project, each part only for the roles
 *   that see it on screen (costs: cost readers with Costs shown; materials: also Stores; labour:
 *   pay readers with Payroll shown), else null, shown as "Not shown", never ₦0.
 */

type Client = SupabaseClient<Database>;

const NO_CONTROL = /^[^\p{Cc}<>]*$/u;
const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);

const plainText = (min: number, max: number, what: string) =>
  z
    .string()
    .transform((v) => v.replace(/\s+/g, " ").trim())
    .pipe(
      z
        .string()
        .min(min, `Say ${what}`)
        .max(max, `Keep it to ${max.toLocaleString("en-NG")} characters`)
        .regex(NO_CONTROL, "Remove the special characters")
        .refine((v) => !/(:\/\/|www\.)/i.test(v), "Leave out web addresses")
        .refine((v) => !hasPersonalNumber(v), PERSONAL_NUMBER_MESSAGE),
    );

const naira = z
  .string()
  .trim()
  .transform((v, ctx): Kobo => {
    try {
      const k = parseNairaToKobo(v);
      if (k <= 0n || k > MAX_BUDGET_KOBO) throw new RangeError("range");
      return k;
    } catch {
      ctx.addIssue({
        code: "custom",
        message: "Enter an amount above ₦0 and at most ₦10,000,000,000",
      });
      return z.NEVER;
    }
  });

const optionalId = (message: string) =>
  z.preprocess(blankToNull, z.uuid(message).nullable().default(null));

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

const FIELD_OF: Readonly<Record<string, string>> = {
  MLBG3: "category",
  MLBG4: "phaseId",
  MLBG6: "amount",
  MLBG9: "reason",
};

/** Database refusals in plain English. */
export function fromBudgetDbError(error: { code: string; message: string }): never {
  if (/^MLBG[1-9]$/.test(error.code) || error.code === "22023" || error.code === "P0002") {
    const field = FIELD_OF[error.code];
    throw new MutationError("invalid", error.message, field ? { [field]: error.message } : {});
  }
  if (error.code === "MLAR1") throw new MutationError("forbidden", error.message);
  if (error.code === "42501") {
    throw new MutationError(
      "forbidden",
      "Only an owner, a super admin, an admin, an operations manager or someone with Projects sets a project's budget.",
    );
  }
  if (error.code === "23505") {
    throw new MutationError("invalid", "That was already saved. Refresh the page.");
  }
  throw new Error(`Project budget write failed (${error.code})`);
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/**
 * The form's category: `labour`, `materials` or `cost:<cost category id>`, split into the
 * database's category and cost category.
 */
const categoryChoice = z
  .string("Choose labour, materials or a cost category.")
  .trim()
  .transform((v, ctx): { category: BudgetCategory; costCategoryId: string | null } => {
    if (v === "labour" || v === "materials") return { category: v, costCategoryId: null };
    const id = v.startsWith("cost:") ? v.slice(5) : "";
    if (z.uuid().safeParse(id).success) return { category: "cost", costCategoryId: id };
    ctx.addIssue({ code: "custom", message: "Choose labour, materials or a cost category." });
    return z.NEVER;
  });

export const saveBudgetLineSchema = z
  .object({
    projectId: z.uuid("Choose the project."),
    /** Empty for a new line; the line to change otherwise. */
    lineId: optionalId("Choose the line."),
    /** The version the person saw (a change only). */
    baseVersion: z.preprocess(
      blankToNull,
      z.coerce.number().int().min(1).max(1000).nullable().default(null),
    ),
    category: categoryChoice,
    phaseId: optionalId("Choose one of this project's phases, or none."),
    description: plainText(2, 200, "what the line is for"),
    amount: naira,
    reason: z.preprocess(blankToNull, plainText(3, 500, "why").nullable().default(null)),
  })
  .superRefine((v, ctx) => {
    if (v.lineId !== null && v.baseVersion === null) {
      ctx.addIssue({
        code: "custom",
        path: ["lineId"],
        message: "Refresh the page and try again.",
      });
    }
    if (v.lineId !== null && v.reason === null) {
      ctx.addIssue({ code: "custom", path: ["reason"], message: "Say why the line changes." });
    }
  });

export type SaveBudgetLineInput = z.output<typeof saveBudgetLineSchema>;

export const saveBudgetLineSpec: MutationSpec<
  typeof saveBudgetLineSchema,
  { id: string; lineId: string; version: number }
> = {
  area: "projects",
  schema: saveBudgetLineSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("save_project_budget_line", {
      p_organisation_id: organisationId,
      p_project_id: data.projectId,
      p_line_id: data.lineId ?? undefined,
      p_base_version: data.baseVersion ?? undefined,
      p_category: data.category.category,
      p_cost_category_id: data.category.costCategoryId ?? undefined,
      p_phase_id: data.phaseId ?? undefined,
      p_description: data.description,
      // Whole kobo as text: no number ever holds kobo.
      p_amount_kobo: data.amount.toString(),
      p_reason: data.lineId === null ? undefined : (data.reason ?? undefined),
    });
    if (error) fromBudgetDbError(error);
    const row = (saved ?? {}) as { id?: string; line_id?: string; version?: number };
    return {
      id: String(row.id ?? ""),
      lineId: String(row.line_id ?? ""),
      version: Number(row.version ?? 1),
    };
  },
};

export const removeBudgetLineSchema = z.object({
  projectId: z.uuid("Choose the project."),
  lineId: z.uuid("Choose the line."),
  baseVersion: z.coerce.number("Refresh the page and try again.").int().min(1).max(1000),
  reason: plainText(3, 500, "why the line is removed"),
});

export const removeBudgetLineSpec: MutationSpec<
  typeof removeBudgetLineSchema,
  { id: string; version: number }
> = {
  area: "projects",
  schema: removeBudgetLineSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("remove_project_budget_line", {
      p_organisation_id: organisationId,
      p_project_id: data.projectId,
      p_line_id: data.lineId,
      p_base_version: data.baseVersion,
      p_reason: data.reason,
    });
    if (error) fromBudgetDbError(error);
    const row = (saved ?? {}) as { id?: string; version?: number };
    return { id: String(row.id ?? ""), version: Number(row.version ?? 0) };
  },
};

// ---------------------------------------------------------------------------
// The read
// ---------------------------------------------------------------------------

export interface BudgetLineView extends BudgetLineVersion {
  costCategoryName: string | null;
  phaseName: string | null;
  reason: string | null;
  createdAt: string;
  createdByName: string;
}

export interface BudgetHistoryView {
  id: string;
  lineId: string;
  version: number;
  category: BudgetCategory;
  costCategoryName: string | null;
  phaseName: string | null;
  description: string;
  amountKobo: Kobo;
  removed: boolean;
  reason: string | null;
  createdAt: string;
  createdByName: string;
}

export interface ProjectBudgetView {
  asOf: string;
  /** The lines in force. */
  lines: BudgetLineView[];
  /** Earlier versions and removals, newest first. */
  history: BudgetHistoryView[];
  /** How many earlier versions and removals there are in all (the read returns the latest 300). */
  historyTotal: number;
  seen: { costs: boolean; materials: boolean; labour: boolean };
  actual: {
    /** By cost category id, with its name; null when costs are hidden. */
    costs: { costCategoryId: string; name: string; amountKobo: Kobo }[] | null;
    costsKobo: Kobo | null;
    materialsKobo: Kobo | null;
    labourKobo: Kobo | null;
    /** Approved minutes on days tagged to the project (every reader: hours, never pay). */
    labourMinutes: number;
    /** Of those, minutes no released pay run has paid yet (counted in no naira figure). */
    labourMinutesWaiting: number;
  };
  totals: { budgetKobo: Kobo; actualKobo: Kobo | null; varianceKobo: Kobo | null };
  /** The company's active cost categories a line may name (names only). */
  categories: { id: string; name: string }[];
  youRun: boolean;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const strOrNull = (v: unknown) => (typeof v === "string" ? v : null);
const num = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0) || 0);
const koboOrNull = (v: unknown): Kobo | null =>
  typeof v === "string" || typeof v === "number" ? toKobo(v) : null;
const list = (v: unknown) =>
  (Array.isArray(v) ? v : []).filter(
    (x): x is Record<string, unknown> => typeof x === "object" && x !== null,
  );
const category = (v: unknown): BudgetCategory => (isBudgetCategory(v) ? v : "cost");

/** Parses `project_budget`'s JSON. Pure; exported for tests. */
export function toProjectBudget(data: unknown): ProjectBudgetView {
  const root = (data ?? {}) as Record<string, unknown>;
  const seen = (root.seen ?? {}) as Record<string, unknown>;
  const actual = (root.actual ?? {}) as Record<string, unknown>;
  const totals = (root.totals ?? {}) as Record<string, unknown>;
  return {
    asOf: str(root.as_of),
    lines: list(root.lines).map((r) => ({
      id: str(r.id),
      lineId: str(r.line_id),
      version: num(r.version),
      category: category(r.category),
      costCategoryId: strOrNull(r.cost_category_id),
      costCategoryName: strOrNull(r.cost_category_name),
      phaseId: strOrNull(r.phase_id),
      phaseName: strOrNull(r.phase_name),
      description: str(r.description),
      amountKobo: koboOrNull(r.amount_kobo) ?? 0n,
      removed: false,
      reason: strOrNull(r.reason),
      createdAt: str(r.created_at),
      createdByName: str(r.created_by_name) || "A team member",
    })),
    history: list(root.history).map((r) => ({
      id: str(r.id),
      lineId: str(r.line_id),
      version: num(r.version),
      category: category(r.category),
      costCategoryName: strOrNull(r.cost_category_name),
      phaseName: strOrNull(r.phase_name),
      description: str(r.description),
      amountKobo: koboOrNull(r.amount_kobo) ?? 0n,
      removed: r.removed === true,
      reason: strOrNull(r.reason),
      createdAt: str(r.created_at),
      createdByName: str(r.created_by_name) || "A team member",
    })),
    historyTotal: typeof root.history_total === "number" ? root.history_total : 0,
    seen: {
      costs: seen.costs === true,
      materials: seen.materials === true,
      labour: seen.labour === true,
    },
    actual: {
      costs: Array.isArray(actual.costs)
        ? list(actual.costs).map((c) => ({
            costCategoryId: str(c.cost_category_id),
            name: str(c.cost_category_name) || "Category",
            amountKobo: koboOrNull(c.amount_kobo) ?? 0n,
          }))
        : null,
      costsKobo: koboOrNull(actual.costs_kobo),
      materialsKobo: koboOrNull(actual.materials_kobo),
      labourKobo: koboOrNull(actual.labour_kobo),
      labourMinutes: num(actual.labour_minutes),
      labourMinutesWaiting: num(actual.labour_minutes_waiting),
    },
    totals: {
      budgetKobo: koboOrNull(totals.budget_kobo) ?? 0n,
      actualKobo: koboOrNull(totals.actual_kobo),
      varianceKobo: koboOrNull(totals.variance_kobo),
    },
    categories: list(root.categories).map((c) => ({ id: str(c.id), name: str(c.name) })),
    youRun: root.you_run === true,
  };
}

/** A project's budget (`project_budget`), or null when refused. */
export async function loadProjectBudget(
  supabase: Client,
  organisationId: string,
  projectId: string,
): Promise<ProjectBudgetView | null> {
  const { data, error } = await supabase.rpc("project_budget", {
    p_organisation_id: organisationId,
    p_project_id: projectId,
  });
  if (error) {
    if (error.code === "42501" || error.code === "MLAR1" || error.code === "P0002") return null;
    throw new Error(`Could not read the project's budget (${error.code})`);
  }
  return toProjectBudget(data);
}
