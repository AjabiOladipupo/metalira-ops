import { allocateKobo, sumKobo, type Kobo } from "@/lib/money";
import { costMonthAmounts, type CostEntrySchedule, type Month } from "@/lib/revenue/costs";

/**
 * Slice 8.4: a project's budget and costing (docs/PHASE_8.md "What 8.4 built"; migration
 * 20261211140000_project_budget.sql). Pure maths shared by the server, the page and the tests;
 * the database's `project_budget` read does the same sums (tests/rls/project-budget.test.ts).
 *
 * - Budget lines are entered by a person only, as numbered versions: the line in force is its
 *   latest version, unless that one is a removal.
 * - Actuals are what is tagged to the project: costs (7.1, month by month to the month read,
 *   reversals netted), materials (7.2's issues less returns at the ledger's value; an equipment
 *   issue that went to costs counts there, once) and labour (7.0's released payslip cost shared
 *   by approved minutes between the project's days and the worker's other days).
 * - A part the reader doesn't see is null ("Not shown"), never 0n; a total that needs it is null.
 *
 * Done-when 3: the rows add up, to the kobo, to the lines in force and to the actuals
 * (fixtures/projects/budget.json).
 */

export const BUDGET_CATEGORIES = ["labour", "materials", "cost"] as const;
export type BudgetCategory = (typeof BUDGET_CATEGORIES)[number];

export const BUDGET_CATEGORY_LABELS: Record<BudgetCategory, string> = {
  labour: "Labour",
  materials: "Materials",
  cost: "Cost category",
};

/** The most lines in force a project holds (the database's MLBG8). */
export const MAX_BUDGET_LINES = 200;
/** ₦10,000,000,000: the most one line holds (MLBG6), as one cost entry. */
export const MAX_BUDGET_KOBO = 1_000_000_000_000n;

export function isBudgetCategory(value: unknown): value is BudgetCategory {
  return typeof value === "string" && (BUDGET_CATEGORIES as readonly string[]).includes(value);
}

/** One stored version of a budget line. */
export interface BudgetLineVersion {
  id: string;
  lineId: string;
  version: number;
  category: BudgetCategory;
  /** The 7.1 cost category of a `cost` line; null for labour and materials. */
  costCategoryId: string | null;
  phaseId: string | null;
  description: string;
  amountKobo: Kobo;
  removed: boolean;
}

/** The lines in force: each line's latest version, left out when that version is a removal. */
export function linesInForce<T extends BudgetLineVersion>(versions: readonly T[]): T[] {
  const latest = new Map<string, T>();
  for (const v of versions) {
    const seen = latest.get(v.lineId);
    if (!seen || v.version > seen.version) latest.set(v.lineId, v);
  }
  return [...latest.values()].filter((v) => !v.removed);
}

/** The key actuals and lines meet on: `labour`, `materials` or `cost:<category id>`. */
export function budgetKey(category: BudgetCategory, costCategoryId: string | null): string {
  if (category === "cost") {
    if (!costCategoryId) throw new RangeError("A cost line names its cost category");
    return `cost:${costCategoryId}`;
  }
  return category;
}

// ---------------------------------------------------------------------------
// Actuals
// ---------------------------------------------------------------------------

/**
 * What one cost entry counts from its start month to `asOf`, both included, by 7.1's month maths
 * (`costMonthAmounts`): signed as the entry, so a reversal nets its original to 0.
 */
export function costToDate(entry: CostEntrySchedule, asOf: Month): Kobo {
  if (entry.startMonth > asOf) return 0n;
  return sumKobo(costMonthAmounts(entry, entry.startMonth, asOf).map((m) => m.amountKobo));
}

export interface ProjectCostEntry extends CostEntrySchedule {
  categoryId: string;
}

/** Costs tagged to the project to `asOf`, by cost category (reversals netted). */
export function costsByCategory(
  entries: readonly ProjectCostEntry[],
  asOf: Month,
): Map<string, Kobo> {
  const out = new Map<string, Kobo>();
  for (const e of entries) {
    out.set(e.categoryId, (out.get(e.categoryId) ?? 0n) + costToDate(e, asOf));
  }
  return out;
}

export interface ProjectMovement {
  kind: "issue" | "return";
  /** Signed as the ledger: an issue negative, a return positive. */
  valueKobo: Kobo;
  /** The spread cost an equipment issue went to (7.2), if any. */
  costEntryId: string | null;
}

/**
 * Materials issued to the project less returned from it, at the ledger's value with its sign
 * turned. An issue that went to costs counts there, once; here only when that cost is reversed
 * (as 7.5's margins).
 */
export function materialsActual(
  movements: readonly ProjectMovement[],
  reversedCostEntryIds: ReadonlySet<string>,
): Kobo {
  return -sumKobo(
    movements
      .filter((m) => m.costEntryId === null || reversedCostEntryIds.has(m.costEntryId))
      .map((m) => m.valueKobo),
  );
}

/** One released payslip of a worker with days on the project. */
export interface LabourSlip {
  /** The payslip's employer cost (gross + employer pension + NSITF + ITF, 7.0). */
  costKobo: Kobo;
  /** Approved minutes (worked + overtime) in the run's period on days tagged to the project. */
  projectMinutes: bigint;
  /** The worker's other approved minutes in the same period. */
  otherMinutes: bigint;
}

/**
 * The project's share of each payslip, by minutes, largest remainder with ties to the project's
 * share (the database's `private.allocate_kobo` over [project, other]).
 */
export function labourShare(slip: LabourSlip): Kobo {
  if (slip.projectMinutes <= 0n) return 0n;
  const other = slip.otherMinutes > 0n ? slip.otherMinutes : 0n;
  return allocateKobo(slip.costKobo, [slip.projectMinutes, other])[0] ?? 0n;
}

export function labourActual(slips: readonly LabourSlip[]): Kobo {
  return sumKobo(slips.map(labourShare));
}

// ---------------------------------------------------------------------------
// Budget versus actual
// ---------------------------------------------------------------------------

/** The actuals the reader sees: null for a part hidden from them. */
export interface BudgetActuals {
  /** By cost category id. */
  costs: ReadonlyMap<string, Kobo> | null;
  materialsKobo: Kobo | null;
  labourKobo: Kobo | null;
}

export interface BudgetRow<T extends BudgetLineVersion = BudgetLineVersion> {
  key: string;
  category: BudgetCategory;
  costCategoryId: string | null;
  /** The lines in force under this key (empty for an actual with no budget). */
  lines: T[];
  budgetKobo: Kobo;
  /** Null when the reader doesn't see this part. */
  actualKobo: Kobo | null;
  /** Budget less actual: above 0 is left to spend, below 0 is over budget. Null with the actual. */
  varianceKobo: Kobo | null;
}

export interface PhaseRow<T extends BudgetLineVersion = BudgetLineVersion> {
  phaseId: string | null;
  lines: T[];
  budgetKobo: Kobo;
}

export interface BudgetVersusActual<T extends BudgetLineVersion = BudgetLineVersion> {
  rows: BudgetRow<T>[];
  phases: PhaseRow<T>[];
  totals: {
    budgetKobo: Kobo;
    /** Costs + materials + labour; null when any part is hidden. */
    actualKobo: Kobo | null;
    varianceKobo: Kobo | null;
  };
}

const ORDER: Record<BudgetCategory, number> = { labour: 0, materials: 1, cost: 2 };

/**
 * Budget versus actual by category (each budget line's category; an actual with no line is its
 * own row with a ₦0 budget), by phase (budget only: costs, stock and work are tagged to the
 * project, not to a phase), and the totals. Every row's budget sums to the lines in force; every
 * shown actual sums to the actual total.
 */
export function budgetVersusActual<T extends BudgetLineVersion>(
  lines: readonly T[],
  actuals: BudgetActuals,
  phaseOrder: readonly string[] = [],
): BudgetVersusActual<T> {
  const rows = new Map<string, BudgetRow<T>>();
  const row = (category: BudgetCategory, costCategoryId: string | null): BudgetRow<T> => {
    const key = budgetKey(category, costCategoryId);
    let r = rows.get(key);
    if (!r) {
      r = {
        key,
        category,
        costCategoryId,
        lines: [],
        budgetKobo: 0n,
        actualKobo: null,
        varianceKobo: null,
      };
      rows.set(key, r);
    }
    return r;
  };
  for (const line of lines) {
    if (line.removed) throw new RangeError("Pass the lines in force only");
    const r = row(line.category, line.costCategoryId);
    r.lines.push(line);
    r.budgetKobo += line.amountKobo;
  }
  row("labour", null);
  row("materials", null);
  if (actuals.costs) {
    for (const [categoryId, amount] of actuals.costs) {
      if (amount !== 0n) row("cost", categoryId);
    }
  }
  for (const r of rows.values()) {
    r.actualKobo =
      r.category === "labour"
        ? actuals.labourKobo
        : r.category === "materials"
          ? actuals.materialsKobo
          : actuals.costs
            ? (actuals.costs.get(r.costCategoryId ?? "") ?? 0n)
            : null;
    r.varianceKobo = r.actualKobo === null ? null : r.budgetKobo - r.actualKobo;
  }
  // Labour and materials rows stay only when budgeted or spent.
  const kept = [...rows.values()].filter(
    (r) => r.category === "cost" || r.lines.length > 0 || (r.actualKobo ?? 0n) !== 0n,
  );
  kept.sort((a, b) =>
    ORDER[a.category] !== ORDER[b.category]
      ? ORDER[a.category] - ORDER[b.category]
      : a.key < b.key
        ? -1
        : a.key > b.key
          ? 1
          : 0,
  );

  const phaseMap = new Map<string | null, PhaseRow<T>>();
  for (const line of lines) {
    let p = phaseMap.get(line.phaseId);
    if (!p) {
      p = { phaseId: line.phaseId, lines: [], budgetKobo: 0n };
      phaseMap.set(line.phaseId, p);
    }
    p.lines.push(line);
    p.budgetKobo += line.amountKobo;
  }
  const rank = (id: string | null) => {
    if (id === null) return Number.MAX_SAFE_INTEGER;
    const i = phaseOrder.indexOf(id);
    return i < 0 ? Number.MAX_SAFE_INTEGER - 1 : i;
  };
  const phases = [...phaseMap.values()].sort((a, b) => rank(a.phaseId) - rank(b.phaseId));

  const budgetKobo = sumKobo(lines.map((l) => l.amountKobo));
  const actualKobo =
    actuals.costs && actuals.materialsKobo !== null && actuals.labourKobo !== null
      ? sumKobo([...actuals.costs.values()]) + actuals.materialsKobo + actuals.labourKobo
      : null;
  return {
    rows: kept,
    phases,
    totals: {
      budgetKobo,
      actualKobo,
      varianceKobo: actualKobo === null ? null : budgetKobo - actualKobo,
    },
  };
}

/** Everything tagged to a project, as the fixture and the database read hold it. */
export interface ProjectBudgetSources<T extends BudgetLineVersion = BudgetLineVersion> {
  versions: readonly T[];
  costEntries: readonly (ProjectCostEntry & { id: string; reversesId: string | null })[];
  movements: readonly ProjectMovement[];
  labourSlips: readonly LabourSlip[];
  asOf: Month;
  seen: { costs: boolean; materials: boolean; labour: boolean };
}

/** Budget versus actual straight from the sources (the fixture's path). */
export function projectBudgetFromSources<T extends BudgetLineVersion>(
  sources: ProjectBudgetSources<T>,
  phaseOrder: readonly string[] = [],
): BudgetVersusActual<T> {
  const reversed = new Set(
    sources.costEntries.flatMap((e) => (e.reversesId === null ? [] : [e.reversesId])),
  );
  const seenMaterials = sources.seen.costs && sources.seen.materials;
  return budgetVersusActual(
    linesInForce(sources.versions),
    {
      costs: sources.seen.costs ? costsByCategory(sources.costEntries, sources.asOf) : null,
      materialsKobo: seenMaterials ? materialsActual(sources.movements, reversed) : null,
      labourKobo: sources.seen.labour ? labourActual(sources.labourSlips) : null,
    },
    phaseOrder,
  );
}
