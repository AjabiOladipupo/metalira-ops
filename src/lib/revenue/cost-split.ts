import { allocateKobo, type Kobo } from "@/lib/money";

/**
 * Slice 3.11: one person's labour cost shared across cost tags, for reports only (migration
 * 20270115150000_cost_splits.sql). Payroll never reads it, so pay never changes. A version counts
 * from the first day of its month; the newest version from a month or earlier is in force; one with
 * no parts ends the split. Where each part goes (bucket, site, contract) and the order the kobo is
 * shared in come from the database (private.cost_split_targets), which applies the same rule to the
 * operations manager's totals and to project labour.
 */

export const COST_SPLIT_KINDS = ["grant", "project", "site", "overhead"] as const;
export type CostSplitKind = (typeof COST_SPLIT_KINDS)[number];

export const COST_SPLIT_KIND_LABELS: Record<CostSplitKind, string> = {
  grant: "Grant",
  project: "Project",
  site: "Site",
  overhead: "Overhead",
};

/** For a target whose name the reader doesn't see (HR and projects). */
export const UNNAMED_TARGET_LABELS: Record<CostSplitKind, string> = {
  grant: "A grant",
  project: "A project",
  site: "A site",
  overhead: "Overhead",
};

export const MAX_SPLIT_PARTS = 10;

export interface CostSplitPart {
  kind: CostSplitKind;
  /** Null for overhead. */
  id: string | null;
  /** Basis points: 10,000 is 100%. */
  bps: number;
  bucket: "site" | "office" | "unallocated";
  siteId: string | null;
  contractId: string | null;
}

export interface CostSplitVersion {
  workerId: string;
  version: number;
  /** First day of a month. */
  effectiveFrom: string;
  parts: CostSplitPart[];
}

/** The parts in force for a month (its first day), or null when there is no split. */
export function splitInForce<
  V extends { version: number; effectiveFrom: string; parts: unknown[] },
>(versions: readonly V[], month: string): V | null {
  let found: V | null = null;
  for (const v of versions) {
    if (v.effectiveFrom <= month && (!found || v.version > found.version)) found = v;
  }
  return found && found.parts.length > 0 ? found : null;
}

interface SplitLine {
  workerId: string;
  month: string;
  bucket: "site" | "office" | "unallocated";
  siteId: string | null;
  contractId: string | null;
  periodStart: string;
  approvedMinutes: number;
  costKobo: Kobo;
  basis: string;
  runId: string | null;
  /** "kind|id" of the split part this line is. */
  costTag?: string;
  splitBps?: number;
}

/**
 * Labour cost lines with each split month shared out: per payslip (or estimate), worker and month,
 * the cost is added up and shared by basis points, largest remainder, so no kobo is gained or lost.
 * Months with no split keep their lines untouched; with no splits at all the same list comes back.
 */
export function applyCostSplits<L extends SplitLine>(
  lines: L[],
  versions: readonly CostSplitVersion[],
): L[] {
  if (versions.length === 0) return lines;
  const byWorker = new Map<string, CostSplitVersion[]>();
  for (const v of versions) byWorker.set(v.workerId, [...(byWorker.get(v.workerId) ?? []), v]);

  const out: L[] = [];
  const groups = new Map<string, { first: L; parts: CostSplitPart[]; kobo: Kobo; min: bigint }>();
  for (const line of lines) {
    const split = splitInForce(byWorker.get(line.workerId) ?? [], line.month);
    if (!split) {
      out.push(line);
      continue;
    }
    const key = `${line.basis}|${line.runId ?? ""}|${line.periodStart}|${line.workerId}|${line.month}`;
    const g = groups.get(key) ?? { first: line, parts: split.parts, kobo: 0n, min: 0n };
    g.kobo += line.costKobo;
    g.min += BigInt(line.approvedMinutes);
    groups.set(key, g);
  }
  for (const g of groups.values()) {
    const weights = g.parts.map((p) => BigInt(p.bps));
    const costs = allocateKobo(g.kobo, weights);
    const minutes = allocateKobo(g.min, weights);
    g.parts.forEach((part, i) => {
      out.push({
        ...g.first,
        bucket: part.bucket,
        siteId: part.siteId,
        contractId: part.contractId,
        approvedMinutes: Number(minutes[i] ?? 0n),
        costKobo: costs[i] ?? 0n,
        costTag: `${part.kind}|${part.id ?? ""}`,
        splitBps: part.bps,
      });
    });
  }
  return out;
}

/** "33.33" to 3333; null when it isn't a percentage above 0, at most 100, to two places. */
export function percentToBps(text: string): number | null {
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text.trim().replace(/\s*%$/, ""));
  if (!match) return null;
  const bps = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return bps >= 1 && bps <= 10_000 ? bps : null;
}

/** 3333 to "33.33%", 6000 to "60%". */
export function formatBps(bps: number): string {
  const rest = bps % 100;
  const places = rest === 0 ? "" : `.${String(rest).padStart(2, "0").replace(/0$/, "")}`;
  return `${Math.floor(bps / 100)}${places}%`;
}
