import { sumKobo, type Kobo } from "@/lib/money";
import type { Role } from "@/lib/roles";

import { addMonths, type CostLine, type CostTagKind, type Month } from "./costs";
import type { LabourBasis, LabourBucketKind } from "./labour";
import type { OverheadMonth, PoolPart } from "./overhead";

/**
 * Slice 7.5: margin dashboards (docs/PHASE_7.md "Definitions" and "What 7.5 built"). Pure maths in
 * kobo: the server reads each source as the signed-in person and turns its rows into parts here;
 * parts are then summed by site, client, contract or month.
 *
 * - **Revenue**: posted regular invoice lines plus the credit note lines on them (stored negative,
 *   so added), VAT-exclusive, in the month the invoice's period ends (`revenue_lines`).
 * - **Labour**: 7.0's loaded labour cost lines (Actual or Estimate), or for the operations manager
 *   only a site's total of 3 or more workers' released pay, none above half of it
 *   (`site_labour_totals`, `siteTotalRule`).
 * - **Costs**: 7.1's logged cost lines tagged to a client site, contract, client or worker
 *   (overhead costs, and costs tagged to an office, are in the overhead pool, never here).
 * - **Materials**: 7.2's issues to a client site less returns from it, at the movement's value. An
 *   equipment issue that went to costs (`cost_entry_id`) counts once, as that cost; only when the
 *   cost entry is reversed does the issue count as materials (so a later return nets it). Issues
 *   to an office (and returns from one) are in the overhead pool, never here.
 * - **Overhead**: 7.3's share of the month's pool per client site; the part no site took is "not
 *   by site". The pool is overhead costs, costs and materials at offices (`costPoolParts`, 7.7
 *   review M1) and office pay.
 *
 * A part whose amount is null is "Not shown" to the reader: every total and margin it feeds is
 * then not shown either, never a guess. Labour margin = revenue − labour; contribution margin =
 * labour margin − costs − materials; true margin = contribution margin − overhead.
 */

export const MARGIN_MEASURES = ["revenue", "labour", "costs", "materials", "overhead"] as const;
export type Measure = (typeof MARGIN_MEASURES)[number];

export const MEASURE_LABELS: Record<Measure, string> = {
  revenue: "Revenue",
  labour: "Loaded labour",
  costs: "Direct costs",
  materials: "Materials issued",
  overhead: "Overhead share",
};

export const MARGIN_VIEWS = ["site", "client", "contract", "month"] as const;
export type MarginView = (typeof MARGIN_VIEWS)[number];

export const MARGIN_VIEW_LABELS: Record<MarginView, string> = {
  site: "By site",
  client: "By client",
  contract: "By contract",
  month: "By month",
};

/** The row key for parts that have no site, client or contract ("Not by site" and so on). */
export const NONE = "none";

/** Who opens /app/revenue (the database's `overhead_reader_packs`). */
export const MARGIN_READERS = [
  "owner",
  "super_admin",
  "admin",
  "finance",
  "ops_manager",
] as const satisfies readonly Role[];

/**
 * Owner question 6 (default): the fewest workers with pay above ₦0 whose pay an ops manager sees
 * as one total (review M1: a worker with nothing there doesn't count).
 */
export const MIN_WORKERS_IN_TOTAL = 3;

/**
 * Review M1: the largest share of a total, in percent, that one worker's pay may be. Above it the
 * total is not shown (`dominant`), so the others' small amounts can't hide one person's pay.
 */
export const MAX_WORKER_SHARE_PERCENT = 50;

/** Why an ops manager's labour total is not shown. */
export type LabourTotalReason = "few_workers" | "estimate" | "dominant";

/** The words on screen for each reason, and for a total that leaves correction pay out. */
export const LABOUR_TOTAL_REASON_TEXT: Record<LabourTotalReason, string> = {
  few_workers: "Fewer than 3 people: not shown",
  estimate: "Pay not yet released: not shown",
  dominant: "One person is more than half of it: not shown",
};
export const LABOUR_TOTAL_PARTIAL_TEXT =
  "Some correction pay is left out so one person's pay can't be worked out";

/**
 * The rule `site_labour_totals` applies in the database, for a set of workers' pay (each the
 * worker's sum at one site in one month): shown only when 3 or more have pay above ₦0 and none
 * has more than half of the total. The database applies it to each total, and to each correction
 * or one-off run's part of it (review M2); this mirror is what the unit tests pin.
 */
export function siteTotalRule(workerCosts: readonly Kobo[]): {
  costKobo: Kobo | null;
  reason: "few_workers" | "dominant" | null;
} {
  const total = sumKobo(workerCosts);
  const paid = workerCosts.filter((k) => k > 0n).length;
  if (paid < MIN_WORKERS_IN_TOTAL) return { costKobo: null, reason: "few_workers" };
  const top = workerCosts.reduce((m, k) => (k > m ? k : m), 0n);
  if (top * 100n > total * BigInt(MAX_WORKER_SHARE_PERCENT)) {
    return { costKobo: null, reason: "dominant" };
  }
  return { costKobo: total, reason: null };
}

/** What a part is, for the lines behind a figure. */
export type PartRef =
  | {
      kind: "revenue";
      key: string;
      source: "invoice" | "credit_note";
      invoiceId: string;
      invoiceNumber: string | null;
      creditNoteNumber: string | null;
      description: string;
    }
  | {
      kind: "labour";
      key: string;
      workerId: string;
      bucket: LabourBucketKind;
      minutes: number;
      periodStart: string;
      /** Slice 3.11: this line's share of the person's cost, in basis points. */
      splitBps?: number;
    }
  | {
      kind: "labour_total";
      key: string;
      bucket: LabourBucketKind;
      /**
       * Why the total is not shown: fewer than 3 workers with pay, one worker above half of it,
       * or a day still an estimate.
       */
      reason: LabourTotalReason | null;
      /** Shown, but some correction or one-off pay is left out (review M2). */
      partial: boolean;
    }
  | { kind: "labour_hidden"; key: string }
  | {
      kind: "cost";
      key: string;
      entryId: string;
      originalId: string;
      categoryId: string;
      tagKind: CostTagKind;
      tagId: string | null;
    }
  | {
      kind: "materials";
      key: string;
      movementId: string;
      movementKind: "issue" | "return";
      itemId: string;
      storeId: string;
      qtyMilli: bigint;
      date: string;
    }
  | {
      kind: "overhead";
      key: string;
      /** False for the part of the pool no site took that month. */
      shared: boolean;
      reason: "basis_hidden" | "office_pay_hidden" | null;
      /**
       * The ops manager's office pay in the pool leaves some correction pay out (7.7 review L2),
       * as a partial site total does.
       */
      partial: boolean;
    }
  | {
      /**
       * Slice 13.7: worked days with no agreed price, or that won't be billed. Never an amount.
       * `calendar`: a contract charged by the month, counted in calendar days.
       */
      kind: "unpriced";
      key: string;
      waitingDays: number;
      writtenOffDays: number;
      calendar: boolean;
    };

export interface MarginPart {
  month: Month;
  measure: Measure;
  siteId: string | null;
  contractId: string | null;
  clientId: string | null;
  /** Null: not shown to the reader. */
  amountKobo: Kobo | null;
  /** True when the amount is an estimate (labour not yet paid by a released run). */
  estimate: boolean;
  ref: PartRef;
}

// ---------------------------------------------------------------------------
// Sources to parts
// ---------------------------------------------------------------------------

export interface RevenueLineInput {
  lineKey: string;
  month: Month;
  source: "invoice" | "credit_note";
  invoiceId: string;
  invoiceNumber: string | null;
  creditNoteNumber: string | null;
  clientId: string;
  contractId: string;
  siteId: string | null;
  description: string;
  /** Before VAT; negative for a credit note line. */
  amountKobo: Kobo;
}

export function revenueParts(lines: readonly RevenueLineInput[]): MarginPart[] {
  return lines.map((l) => ({
    month: l.month,
    measure: "revenue",
    siteId: l.siteId,
    contractId: l.contractId,
    clientId: l.clientId,
    amountKobo: l.amountKobo,
    estimate: false,
    ref: {
      kind: "revenue",
      key: l.lineKey,
      source: l.source,
      invoiceId: l.invoiceId,
      invoiceNumber: l.invoiceNumber,
      creditNoteNumber: l.creditNoteNumber,
      description: l.description,
    },
  }));
}

export interface LabourLineInput {
  workerId: string;
  month: Month;
  bucket: LabourBucketKind;
  siteId: string | null;
  contractId: string | null;
  periodStart: string;
  approvedMinutes: number;
  costKobo: Kobo;
  basis: LabourBasis;
  /** The released run, for actual lines. */
  runId: string | null;
  /** Slice 3.11: a part of a cost split. */
  costTag?: string;
  splitBps?: number;
}

/**
 * Loaded labour by worker (owner, super admin, Finance). Office labour is overhead (owner
 * question 7): it feeds the overhead pool, never a site's labour, so it is left out here.
 */
export function labourParts(lines: readonly LabourLineInput[]): MarginPart[] {
  return lines
    .filter((l) => l.bucket !== "office")
    .map((l) => ({
      month: l.month,
      measure: "labour" as const,
      siteId: l.bucket === "site" ? l.siteId : null,
      // A split to a project with a contract and no site keeps the contract (slice 3.11).
      contractId: l.contractId,
      clientId: null,
      amountKobo: l.costKobo,
      estimate: l.basis === "estimate",
      ref: {
        kind: "labour" as const,
        key: `l|${l.basis}|${l.runId ?? ""}|${l.periodStart}|${l.workerId}|${l.month}|${l.bucket}|${l.siteId ?? ""}|${l.contractId ?? ""}${l.costTag ? `|${l.costTag}` : ""}`,
        ...(l.splitBps === undefined ? {} : { splitBps: l.splitBps }),
        workerId: l.workerId,
        bucket: l.bucket,
        minutes: l.approvedMinutes,
        periodStart: l.periodStart,
      },
    }));
}

export interface LabourTotalInput {
  month: Month;
  bucket: LabourBucketKind;
  siteId: string | null;
  /** Null when not shown (fewer than 3 workers, one above half, or an estimate). */
  costKobo: Kobo | null;
  reason: LabourTotalReason | null;
  /** True when some correction or one-off pay is left out of a shown total (review M2). */
  partial: boolean;
}

/**
 * The operations manager's labour: totals per site of 3 or more workers, none above half, office
 * left out. A partial total is shown as it is, with its note (never ₦0 for what is left out).
 */
export function labourTotalParts(rows: readonly LabourTotalInput[]): MarginPart[] {
  return rows
    .filter((r) => r.bucket !== "office")
    .map((r) => ({
      month: r.month,
      measure: "labour" as const,
      siteId: r.bucket === "site" ? r.siteId : null,
      contractId: null,
      clientId: null,
      amountKobo: r.costKobo,
      estimate: false,
      ref: {
        kind: "labour_total" as const,
        key: `t|${r.month}|${r.bucket}|${r.siteId ?? ""}`,
        bucket: r.bucket,
        reason: r.reason,
        partial: r.partial,
      },
    }));
}

/** One hidden labour part a month, for a reader who sees no labour at all (admin). */
export function hiddenLabourParts(months: readonly Month[]): MarginPart[] {
  return months.map((month) => ({
    month,
    measure: "labour",
    siteId: null,
    contractId: null,
    clientId: null,
    amountKobo: null,
    estimate: false,
    ref: { kind: "labour_hidden", key: `h|${month}` },
  }));
}

const NO_OFFICES: ReadonlySet<string> = new Set();

/** A cost tagged to a site that is an office (7.7 review M1): overhead, not a site's cost. */
export function isOfficeCost(
  line: Pick<CostLine, "tagKind" | "tagId">,
  officeSiteIds: ReadonlySet<string>,
): boolean {
  return line.tagKind === "site" && line.tagId !== null && officeSiteIds.has(line.tagId);
}

/**
 * Logged costs that aren't overhead, by what they are tagged to. Costs tagged to an office are
 * overhead (7.7 review M1), so they are left out here and go to the pool (`costPoolParts`).
 */
export function costParts(
  lines: readonly CostLine[],
  officeSiteIds: ReadonlySet<string> = NO_OFFICES,
): MarginPart[] {
  return lines
    .filter((l) => l.tagKind !== "overhead" && !isOfficeCost(l, officeSiteIds))
    .map((l) => ({
      month: l.month,
      measure: "costs" as const,
      siteId: l.tagKind === "site" ? l.tagId : null,
      contractId: l.tagKind === "contract" ? l.tagId : null,
      clientId: l.tagKind === "client" ? l.tagId : null,
      amountKobo: l.amountKobo,
      estimate: false,
      ref: {
        kind: "cost" as const,
        key: `c|${l.entryId}|${l.month}`,
        entryId: l.entryId,
        originalId: l.originalId,
        categoryId: l.categoryId,
        tagKind: l.tagKind,
        tagId: l.tagId,
      },
    }));
}

export interface MaterialMovementInput {
  id: string;
  kind: "issue" | "return";
  storeId: string;
  itemId: string;
  siteId: string;
  /** YYYY-MM-DD. */
  date: string;
  /** Signed as the ledger: an issue negative, a return positive. */
  qtyMilli: bigint;
  /** Signed as the ledger: an issue negative, a return positive. */
  valueKobo: Kobo;
  /** The spread cost an equipment issue went to (7.2), if any. */
  costEntryId: string | null;
}

/** A movement that counts as materials: not one that went to costs, unless that cost is reversed. */
function countsAsMaterials(
  m: MaterialMovementInput,
  reversedCostEntryIds: ReadonlySet<string>,
): boolean {
  return m.costEntryId === null || reversedCostEntryIds.has(m.costEntryId);
}

/**
 * Materials issued to a site less returned from it: the ledger's value with its sign turned (an
 * issue of ₦500 is ₦500 of materials; a return of ₦100 takes ₦100 off). An issue that went to
 * costs counts there, once; it counts here only when its cost entry is reversed. Issues to an
 * office and returns from one are overhead (7.7 review M1): left out here, in `costPoolParts`.
 */
export function materialParts(
  movements: readonly MaterialMovementInput[],
  reversedCostEntryIds: ReadonlySet<string>,
  officeSiteIds: ReadonlySet<string> = NO_OFFICES,
): MarginPart[] {
  return movements
    .filter((m) => countsAsMaterials(m, reversedCostEntryIds) && !officeSiteIds.has(m.siteId))
    .map((m) => ({
      month: `${m.date.slice(0, 7)}-01`,
      measure: "materials" as const,
      siteId: m.siteId,
      contractId: null,
      clientId: null,
      amountKobo: -m.valueKobo,
      estimate: false,
      ref: {
        kind: "materials" as const,
        key: `m|${m.id}`,
        movementId: m.id,
        movementKind: m.kind,
        itemId: m.itemId,
        storeId: m.storeId,
        qtyMilli: m.qtyMilli,
        date: m.date,
      },
    }));
}

/**
 * The overhead pool's cost parts (7.7 review M1; office pay is added by the server from the labour
 * it read): costs tagged overhead and costs tagged to an office, each by its category's rule (else
 * the default), and materials issued to an office less returned from it, by the default rule. So
 * a company's costs and materials at its offices reach the client sites as overhead, and the
 * company's totals still add up (each counts once: here or as a site's costs or materials).
 */
export function costPoolParts(
  costLines: readonly CostLine[],
  movements: readonly MaterialMovementInput[],
  reversedCostEntryIds: ReadonlySet<string>,
  officeSiteIds: ReadonlySet<string>,
): PoolPart[] {
  const pool: PoolPart[] = [];
  for (const line of costLines) {
    if (line.tagKind !== "overhead" && !isOfficeCost(line, officeSiteIds)) continue;
    pool.push({
      month: line.month,
      source: "cost",
      categoryId: line.categoryId,
      amountKobo: line.amountKobo,
    });
  }
  for (const m of movements) {
    if (!officeSiteIds.has(m.siteId) || !countsAsMaterials(m, reversedCostEntryIds)) continue;
    pool.push({
      month: `${m.date.slice(0, 7)}-01`,
      source: "cost",
      categoryId: null,
      amountKobo: -m.valueKobo,
    });
  }
  return pool;
}

/**
 * Overhead shares per client site, and the part no site took ("not by site"). `estimateMonths`:
 * months whose pool holds estimated office pay. `officeHiddenMonths`: months whose office pay the
 * reader can't see, so every share that month is not shown (never a share of part of the pool).
 * `officePartialMonths` (7.7 review L2): months whose office pay, as the ops manager sees it,
 * leaves some correction pay out; their shares are shown with the partial note.
 */
export function overheadParts(
  months: readonly OverheadMonth[],
  estimateMonths: ReadonlySet<Month>,
  officeHiddenMonths: ReadonlySet<Month>,
  officePartialMonths: ReadonlySet<Month> = new Set(),
): MarginPart[] {
  const parts: MarginPart[] = [];
  for (const m of months) {
    const officeHidden = officeHiddenMonths.has(m.month);
    const estimate = estimateMonths.has(m.month);
    const partial = !officeHidden && officePartialMonths.has(m.month);
    for (const s of m.sites) {
      const hidden = officeHidden || s.amountKobo === null;
      parts.push({
        month: m.month,
        measure: "overhead",
        siteId: s.siteId,
        contractId: null,
        clientId: null,
        amountKobo: hidden ? null : s.amountKobo,
        estimate,
        ref: {
          kind: "overhead",
          key: `o|${m.month}|${s.siteId}`,
          shared: true,
          reason: officeHidden ? "office_pay_hidden" : hidden ? "basis_hidden" : null,
          partial,
        },
      });
    }
    // What no site took, plus what is shared on a basis the reader can't see when no site row
    // came back for it: kept apart so the company's totals still add up.
    const notByKobo = m.unallocatedKobo + (m.sites.length === 0 ? m.notShownKobo : 0n);
    const notByHidden = officeHidden || (m.sites.length === 0 && m.notShownKobo !== 0n);
    if (notByKobo !== 0n || notByHidden) {
      parts.push({
        month: m.month,
        measure: "overhead",
        siteId: null,
        contractId: null,
        clientId: null,
        amountKobo: notByHidden ? null : notByKobo,
        estimate,
        ref: {
          kind: "overhead",
          key: `o|${m.month}|`,
          shared: false,
          reason: officeHidden ? "office_pay_hidden" : notByHidden ? "basis_hidden" : null,
          partial,
        },
      });
    }
  }
  return parts;
}

/** Slice 13.7: days with no agreed price (or that won't be billed) on one contract in a month. */
export interface UnpricedDaysInput {
  month: Month;
  clientId: string;
  contractId: string;
  /** Null: charged by the month, for the whole contract; `siteIds` are then its sites. */
  siteId: string | null;
  siteIds: readonly string[];
  waitingDays: number;
  writtenOffDays: number;
}

/**
 * Parts that carry no amount and make the billed figure of their site, client and contract read "No
 * rate agreed yet" instead of ₦0.00 and a loss. A contract charged by the month marks each of its
 * sites, and its days count once.
 */
export function unpricedParts(rows: readonly UnpricedDaysInput[]): MarginPart[] {
  return rows.flatMap((r) => {
    const part = (siteId: string | null): MarginPart => ({
      month: r.month,
      measure: "revenue",
      siteId,
      contractId: r.contractId,
      clientId: r.clientId,
      amountKobo: 0n,
      estimate: false,
      ref: {
        kind: "unpriced",
        key: `u|${r.month}|${r.contractId}|${siteId ?? "-"}`,
        waitingDays: r.waitingDays,
        writtenOffDays: r.writtenOffDays,
        calendar: r.siteId === null,
      },
    });
    return r.siteId !== null || r.siteIds.length === 0 ? [part(r.siteId)] : r.siteIds.map(part);
  });
}

/**
 * How many days have no agreed price, at how many sites, and how many won't be billed. A contract
 * charged by the month has a part at each of its sites and counts once a month, whichever a filter left.
 */
export function unpricedDaysOf(parts: readonly MarginPart[]): {
  waitingDays: number;
  sites: number;
  writtenOffDays: number;
} {
  let waitingDays = 0;
  let writtenOffDays = 0;
  const sites = new Set<string>();
  const counted = new Set<string>();
  for (const { ref, siteId, contractId, month } of parts) {
    if (ref.kind !== "unpriced") continue;
    if (ref.waitingDays > 0 && siteId) sites.add(siteId);
    if (ref.calendar) {
      const once = `${month}|${contractId}`;
      if (counted.has(once)) continue;
      counted.add(once);
    }
    waitingDays += ref.waitingDays;
    writtenOffDays += ref.writtenOffDays;
  }
  return { waitingDays, sites: sites.size, writtenOffDays };
}

// ---------------------------------------------------------------------------
// Contract and client of each part
// ---------------------------------------------------------------------------

export interface DimensionMaps {
  siteClient: ReadonlyMap<string, string | null>;
  contractClient: ReadonlyMap<string, string>;
}

/**
 * Fills each part's contract and client:
 * - a part at a site with no contract of its own (site costs, materials, overhead share, labour
 *   with no approved Work Unit, an ops manager's site total) takes the site's contract when the
 *   site served exactly one contract that month (by the revenue and labour lines the reader
 *   sees); otherwise it stays "not by contract";
 * - the client is the part's own, else its contract's, else its site's.
 */
export function assignDimensions(parts: readonly MarginPart[], maps: DimensionMaps): MarginPart[] {
  const contractsAt = new Map<string, Set<string>>();
  for (const p of parts) {
    if ((p.measure !== "revenue" && p.measure !== "labour") || !p.siteId || !p.contractId) continue;
    const key = `${p.month}|${p.siteId}`;
    const set = contractsAt.get(key) ?? new Set<string>();
    set.add(p.contractId);
    contractsAt.set(key, set);
  }
  return parts.map((p) => {
    let contractId = p.contractId;
    if (contractId === null && p.siteId !== null) {
      const set = contractsAt.get(`${p.month}|${p.siteId}`);
      if (set && set.size === 1) contractId = [...set][0] ?? null;
    }
    const clientId =
      p.clientId ??
      (contractId !== null ? (maps.contractClient.get(contractId) ?? null) : null) ??
      (p.siteId !== null ? (maps.siteClient.get(p.siteId) ?? null) : null);
    return { ...p, contractId, clientId };
  });
}

// ---------------------------------------------------------------------------
// Sums and margins
// ---------------------------------------------------------------------------

export interface Figure {
  /** Null: not shown (some part of it, or the whole source, is hidden from the reader). */
  kobo: Kobo | null;
  /** True when any part is an estimate. */
  estimate: boolean;
  /** True when it holds approved days only and the reader can't see if more wait (pay-state.ts). */
  approvedOnly?: boolean;
  /** Slice 13.7: not shown because some of its days have no agreed price yet ("No rate agreed yet"). */
  noRate?: boolean;
  /**
   * Slice 13.7: a whole month's sum with days left out of what it billed, so it isn't final: a
   * figure below ₦0 here isn't a loss yet.
   */
  notFinal?: boolean;
  /** How many lines are behind it. */
  lines: number;
}

export interface MarginRow {
  key: string;
  figures: Record<Measure, Figure>;
  labourMargin: Figure;
  contributionMargin: Figure;
  trueMargin: Figure;
}

export function keyOf(part: MarginPart, view: MarginView): string {
  switch (view) {
    case "site":
      return part.siteId ?? NONE;
    case "client":
      return part.clientId ?? NONE;
    case "contract":
      return part.contractId ?? NONE;
    case "month":
      return part.month;
  }
}

function figureOf(all: readonly MarginPart[], hidden: boolean, oneRow: boolean): Figure {
  const parts = all.filter((p) => p.ref.kind !== "unpriced");
  const estimate = parts.some((p) => p.estimate);
  // Slice 13.7: a site, client or contract with a day no price covers has no billed figure yet, nor
  // has a month with nothing else billed. Otherwise the month keeps its sum, marked not final.
  const waits =
    !hidden &&
    all.some((p) => p.ref.kind === "unpriced" && p.ref.waitingDays > 0) &&
    parts.every((p) => p.amountKobo !== null);
  if (waits && (oneRow || parts.length === 0)) {
    return { kobo: null, estimate, lines: parts.length, noRate: true };
  }
  if (hidden || parts.some((p) => p.amountKobo === null)) {
    return { kobo: null, estimate, lines: parts.length };
  }
  return {
    kobo: sumKobo(parts.map((p) => p.amountKobo ?? 0n)),
    estimate,
    lines: parts.length,
    ...(waits ? { notFinal: true } : {}),
  };
}

function minus(a: Figure, ...bs: Figure[]): Figure {
  const estimate = a.estimate || bs.some((b) => b.estimate);
  if (a.noRate && bs.every((b) => b.kobo !== null)) {
    return { kobo: null, estimate, lines: 0, noRate: true };
  }
  if (a.kobo === null || bs.some((b) => b.kobo === null)) return { kobo: null, estimate, lines: 0 };
  return {
    kobo: bs.reduce((acc, b) => acc - (b.kobo ?? 0n), a.kobo),
    estimate,
    lines: 0,
    ...(a.notFinal ? { notFinal: true } : {}),
  };
}

/**
 * The figures and the three margins of a set of parts. `oneRow`: they are one site's, client's or
 * contract's, not a whole month's, so a day with no agreed price leaves no billed figure (13.7).
 */
export function marginRow(
  key: string,
  parts: readonly MarginPart[],
  hidden: ReadonlySet<Measure> = new Set(),
  oneRow = false,
): MarginRow {
  const figures = Object.fromEntries(
    MARGIN_MEASURES.map((m) => [
      m,
      figureOf(
        parts.filter((p) => p.measure === m),
        hidden.has(m),
        oneRow,
      ),
    ]),
  ) as Record<Measure, Figure>;
  const labourMargin = minus(figures.revenue, figures.labour);
  const contributionMargin = minus(labourMargin, figures.costs, figures.materials);
  const trueMargin = minus(contributionMargin, figures.overhead);
  return { key, figures, labourMargin, contributionMargin, trueMargin };
}

/**
 * One row per key of `view` (sites, clients, contracts or months) with its figures and margins,
 * ordered by key ("none" last); `hidden` lists measures the reader can't see at all.
 */
export function summarise(
  parts: readonly MarginPart[],
  view: MarginView,
  hidden: ReadonlySet<Measure> = new Set(),
): MarginRow[] {
  const groups = new Map<string, MarginPart[]>();
  for (const p of parts) {
    const key = keyOf(p, view);
    const list = groups.get(key);
    if (list) list.push(p);
    else groups.set(key, [p]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === NONE ? 1 : b === NONE ? -1 : a < b ? -1 : a > b ? 1 : 0))
    .map(([key, list]) => marginRow(key, list, hidden, view !== "month"));
}

/** The parts behind one row of a view in one month (or every month for the month view). */
export function partsFor(
  parts: readonly MarginPart[],
  view: MarginView,
  key: string,
  month: Month | null,
): MarginPart[] {
  return parts.filter((p) => keyOf(p, view) === key && (month === null || p.month === month));
}

/** A site's P&L for a month: posted invoices − labour − logged costs − materials − overhead. */
export interface SitePnl {
  siteId: string;
  month: Month;
  revenueKobo: Kobo | null;
  labourKobo: Kobo | null;
  costsKobo: Kobo | null;
  materialsKobo: Kobo | null;
  overheadKobo: Kobo | null;
  labourMarginKobo: Kobo | null;
  contributionMarginKobo: Kobo | null;
  trueMarginKobo: Kobo | null;
  estimate: boolean;
}

export function sitePnl(
  parts: readonly MarginPart[],
  siteId: string,
  month: Month,
  hidden: ReadonlySet<Measure> = new Set(),
): SitePnl {
  const row = marginRow(siteId, partsFor(parts, "site", siteId, month), hidden, true);
  return {
    siteId,
    month,
    revenueKobo: row.figures.revenue.kobo,
    labourKobo: row.figures.labour.kobo,
    costsKobo: row.figures.costs.kobo,
    materialsKobo: row.figures.materials.kobo,
    overheadKobo: row.figures.overhead.kobo,
    labourMarginKobo: row.labourMargin.kobo,
    contributionMarginKobo: row.contributionMargin.kobo,
    trueMarginKobo: row.trueMargin.kobo,
    estimate: row.trueMargin.estimate,
  };
}

/** The months of the 6-month trend ending with `month`, oldest first. */
export function trendMonths(month: Month): Month[] {
  return Array.from({ length: 6 }, (_, i) => addMonths(month, i - 5));
}
