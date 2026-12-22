import type { RebillableCost } from "@/lib/billing/rebill";
import { sumKobo, type Kobo } from "@/lib/money";

import { monthOfDate, type CostLine, type CostTagKind, type Month } from "./costs";
import { isOfficeCost, type Figure } from "./margins";
import type { Overview } from "./overview";

/**
 * Slice 13.12: the Costs dashboard's figures (docs/PHASE_13.md "13.12 design: Costs"). Nothing here
 * is a new definition: costs are 7.1's month lines, direct and overhead are split as Money overview
 * splits them (`isOfficeCost`), and "to rebill" is 7.4's waiting list.
 */

export interface CostFilter {
  /** Only costs logged to this site or office. */
  siteId: string | null;
  categoryId: string | null;
  tag: CostTagKind | null;
  rebillable: boolean | null;
}

/** The page's filters but the site, which can leave out costs that belong to none. */
function keepsAllButSite(line: CostLine, f: CostFilter): boolean {
  return (
    (f.categoryId === null || line.categoryId === f.categoryId) &&
    (f.tag === null || line.tagKind === f.tag) &&
    (f.rebillable === null || line.rebillable === f.rebillable)
  );
}

export function filterCostLines(lines: readonly CostLine[], f: CostFilter): CostLine[] {
  return lines.filter(
    (l) =>
      keepsAllButSite(l, f) &&
      (f.siteId === null || (l.tagKind === "site" && l.tagId === f.siteId)),
  );
}

export interface CostCards {
  total: Kobo;
  /** Null: a cost is at a site the reader can't see, so it may be an office's. */
  direct: Kobo | null;
  overheads: Kobo | null;
  /** The part of `overheads` logged at the company's own offices. */
  atOffices: Kobo | null;
}

/** Direct and overheads always add up to the total: each line is in exactly one of them. */
export function costCards(
  lines: readonly CostLine[],
  sites: ReadonlyMap<string, { office: boolean }>,
): CostCards {
  const total = sumKobo(lines.map((l) => l.amountKobo));
  if (lines.some((l) => l.tagKind === "site" && !sites.has(l.tagId ?? ""))) {
    return { total, direct: null, overheads: null, atOffices: null };
  }
  const offices = new Set([...sites].flatMap(([id, s]) => (s.office ? [id] : [])));
  const atOffices = sumKobo(lines.filter((l) => isOfficeCost(l, offices)).map((l) => l.amountKobo));
  const tagged = sumKobo(lines.filter((l) => l.tagKind === "overhead").map((l) => l.amountKobo));
  return { total, direct: total - tagged - atOffices, overheads: tagged + atOffices, atOffices };
}

/** What a site filter leaves out only because it belongs to no site. */
export function notAtASite(
  lines: readonly CostLine[],
  f: CostFilter,
): { total: Kobo; overheads: Kobo } | null {
  if (f.siteId === null) return null;
  const left = lines.filter((l) => l.tagKind !== "site" && keepsAllButSite(l, f));
  if (left.length === 0) return null;
  return {
    total: sumKobo(left.map((l) => l.amountKobo)),
    overheads: sumKobo(left.filter((l) => l.tagKind === "overhead").map((l) => l.amountKobo)),
  };
}

export interface ToRebill {
  /** Whole costs and materials not on an invoice yet, before markup and VAT. */
  total: Kobo;
  /** The part of `total` that is materials from the stores. */
  materials: Kobo;
  /** Materials a category or For filter leaves out: stock has neither. */
  materialsLeftOut: Kobo;
  /** What a site filter leaves out only because it is for a client or contract, not a site. */
  notAtASite: Kobo;
}

/** A cost was logged between the reads of the costs and of the waiting list. */
export class RebillReadsDifferError extends Error {
  constructor() {
    super("A cost waiting to be billed isn't among the month's costs");
    this.name = "RebillReadsDifferError";
  }
}

/**
 * 7.4's waiting list for the page's month and filters: a cost by its own month, stock by its day.
 * `entries` are the costs read for the page, for their category and what they are for.
 */
export function toRebill(
  waiting: readonly RebillableCost[],
  entries: ReadonlyMap<string, { categoryId: string; tagKind: CostTagKind }>,
  month: Month,
  f: CostFilter,
): ToRebill {
  const inMonth = waiting.filter(
    (w) => (w.costMonth ?? monthOfDate(w.itemDate)) === month && f.rebillable !== false,
  );
  const here = inMonth.filter((w) => f.siteId === null || w.siteId === f.siteId);
  const sum = (list: readonly RebillableCost[]) => sumKobo(list.map((w) => w.costKobo));
  const stock = sum(here.filter((w) => w.sourceKind === "stock_movement"));
  const matches = (w: RebillableCost) => {
    if (w.sourceKind !== "cost_entry") return false;
    if (f.categoryId === null && f.tag === null) return true;
    const entry = entries.get(w.costEntryId ?? "");
    if (!entry) throw new RebillReadsDifferError();
    return (
      (f.categoryId === null || entry.categoryId === f.categoryId) &&
      (f.tag === null || entry.tagKind === f.tag)
    );
  };
  const costs = sum(here.filter(matches));
  const noStock = f.categoryId !== null || f.tag !== null;
  return {
    total: noStock ? costs : costs + stock,
    materials: noStock ? 0n : stock,
    materialsLeftOut: noStock ? stock : 0n,
    notAtASite:
      f.siteId === null ? 0n : sum(inMonth.filter((w) => w.siteId === null).filter(matches)),
  };
}

/** 7.4's waiting list as the page read it, or why there is none. */
export type Waiting =
  /** Clients and billing is off: nothing is rebilled. */
  | { state: "off" }
  /** The role reads neither Ready to bill nor Invoices. */
  | { state: "hidden" }
  | { state: "failed" }
  | { state: "future" }
  /** `storesHidden`: the database keeps waiting materials from a role that hides Stores. */
  | { state: "read"; costs: RebillableCost[]; storesHidden: boolean };

export type WaitingFigure =
  | { state: "off" | "hidden" | "failed" | "future" }
  | ({ state: "read"; storesHidden: boolean } & ToRebill);

/** The card's figure; "failed" when the two reads don't hold the same costs, never a part. */
export function waitingFigure(
  waiting: Waiting,
  entries: Parameters<typeof toRebill>[1],
  month: Month,
  f: CostFilter,
): WaitingFigure {
  if (waiting.state !== "read") return waiting;
  try {
    return {
      state: "read",
      storesHidden: waiting.storesHidden,
      ...toRebill(waiting.costs, entries, month, f),
    };
  } catch (error) {
    if (error instanceof RebillReadsDifferError) return { state: "failed" };
    throw error;
  }
}

export interface FitLine {
  id: "logged" | "materials" | "office_pay" | "overhead_share" | "other";
  figure: Figure;
  /** Why the figure is nothing, when ₦0.00 would read as an answer. */
  empty?: "not_worked_out" | "none" | "no_hours" | "not_shared";
}

/** What `MarginsResult.offices` holds for one month. */
export interface OfficeMonth {
  materialsKobo: Kobo | null;
  payKobo: Kobo | null;
  /** The month's whole overhead pool; null when the reader sees no shares of it. */
  poolKobo: Kobo | null;
  /** Whether all of the pool is shared by approved hours. */
  byHours: boolean;
}

/** `kobo` with the marks of the figure it is a part of. */
const partOf = (whole: Figure, kobo: Kobo | null): Figure => ({ ...whole, kobo });
const LOGGED: Figure = { kobo: 0n, estimate: false, lines: 0 };

/**
 * "How this fits Money overview": that page's own "Other costs" for the same month and site, and
 * what it is made of. The whole company: the costs logged, materials from the stores and office
 * staff pay. One client's site: the costs and materials there and its share of the overheads, which
 * hold office staff pay. A part the reader can't see hides the sum too, and office pay is never
 * shown where Money overview hides the overheads. Null when the parts don't add up to that page's
 * figure: better nothing than two answers.
 */
export function fitWithOverview(input: {
  /** Every cost logged in the month (and site), with no other filter. */
  logged: Kobo;
  /** `buildOverview` for the month and site. */
  overview: Pick<Overview, "total" | "margins">;
  /** `MarginsResult.offices` for the month. */
  offices: OfficeMonth;
  siteId: string | null;
}): FitLine[] | null {
  const { logged, overview, offices, siteId } = input;
  const { materials, overhead } = overview.margins.total.figures;
  const other = overview.total.other;
  const lines: FitLine[] =
    siteId !== null
      ? [
          { id: "logged", figure: partOf(LOGGED, logged) },
          { id: "materials", figure: materials },
          {
            id: "overhead_share",
            figure: overhead,
            ...(overhead.kobo === 0n && offices.poolKobo !== null && offices.poolKobo !== 0n
              ? { empty: offices.byHours ? ("no_hours" as const) : ("not_shared" as const) }
              : {}),
          },
        ]
      : [
          { id: "logged", figure: partOf(LOGGED, logged) },
          {
            id: "materials",
            figure: partOf(
              materials,
              materials.kobo === null || offices.materialsKobo === null
                ? null
                : materials.kobo + offices.materialsKobo,
            ),
          },
          {
            id: "office_pay",
            figure: partOf(overhead, overhead.kobo === null ? null : offices.payKobo),
            ...(offices.payKobo === 0n
              ? {
                  empty:
                    overhead.estimate || overhead.approvedOnly
                      ? ("not_worked_out" as const)
                      : ("none" as const),
                }
              : {}),
          },
        ];
  // The sum is no firmer than its parts, even one with nothing in it yet.
  const sum: Figure = {
    ...other,
    estimate: other.estimate || lines.some((l) => l.figure.estimate),
    ...(other.approvedOnly || lines.some((l) => l.figure.approvedOnly)
      ? { approvedOnly: true }
      : {}),
  };
  const known = lines.flatMap((l) => (l.figure.kobo === null ? [] : [l.figure.kobo]));
  if (known.length < lines.length) {
    return [...lines, { id: "other", figure: { ...sum, kobo: null } }];
  }
  if (other.kobo !== null && sumKobo(known) !== other.kobo) return null;
  return [...lines, { id: "other", figure: sum }];
}
