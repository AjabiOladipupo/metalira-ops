import { allocateKobo, sumKobo, type Kobo } from "@/lib/money";
import type { Role } from "@/lib/roles";

import type { Month } from "./costs";

/**
 * Slice 7.3: overhead allocation (docs/PHASE_7.md "What 7.3 built"). Pure maths: a month's
 * overhead pool (7.1 costs tagged overhead, plus office labour when the reader sees pay) is shared
 * across the company's client sites by the rule in force for each part of it:
 *
 * - a cost line follows its category's rule when it has one, else the company default;
 * - office labour follows the company default;
 * - with no rule at all the basis is approved hours (owner question 2).
 *
 * Each basis's part of the pool is shared once, by largest remainder (`allocateKobo`) over the
 * sites in id order ("C" order), so the shares add up to the pool exactly. When no site has any of
 * that basis in the month (no approved hours, nobody, or no net revenue above ₦0), that part stays
 * unallocated. A site's revenue below ₦0 (more credited than invoiced) counts as none.
 */

export const OVERHEAD_BASES = ["approved_hours", "headcount", "revenue"] as const;
export type OverheadBasis = (typeof OVERHEAD_BASES)[number];

/** Owner question 2: the basis when the company has set no rule. */
export const DEFAULT_OVERHEAD_BASIS: OverheadBasis = "approved_hours";

export const OVERHEAD_BASIS_LABELS: Record<OverheadBasis, string> = {
  approved_hours: "Approved hours",
  headcount: "Headcount",
  revenue: "Revenue",
};

/** Who changes the rules (the database's writers). */
export const OVERHEAD_WRITERS = [
  "owner",
  "super_admin",
  "finance",
] as const satisfies readonly Role[];

/** Who reads the rules and the shares. */
export const OVERHEAD_READERS = [
  ...OVERHEAD_WRITERS,
  "admin",
  "ops_manager",
] as const satisfies readonly Role[];

export interface OverheadRule {
  id: string;
  /** Null: the company default. */
  categoryId: string | null;
  basis: OverheadBasis;
  /** A month's first day. */
  effectiveFrom: string;
  /** A month's last day, or null while open. */
  effectiveTo: string | null;
}

/** The rule version of `categoryId` (null: the default) in force in `month`, if any. */
export function ruleOn(
  rules: readonly OverheadRule[],
  categoryId: string | null,
  month: Month,
): OverheadRule | undefined {
  return rules.find(
    (r) =>
      r.categoryId === categoryId &&
      r.effectiveFrom <= month &&
      (r.effectiveTo === null || r.effectiveTo >= month),
  );
}

/** The basis a part of the pool follows in `month`: its category's rule, the default's, else hours. */
export function basisOn(
  rules: readonly OverheadRule[],
  categoryId: string | null,
  month: Month,
): OverheadBasis {
  if (categoryId !== null) {
    const own = ruleOn(rules, categoryId, month);
    if (own) return own.basis;
  }
  return ruleOn(rules, null, month)?.basis ?? DEFAULT_OVERHEAD_BASIS;
}

/** One client site's basis in one month (from the `overhead_basis` read). */
export interface SiteBasis {
  month: Month;
  siteId: string;
  /** Null when the reader may not see timesheet days (review M1). */
  approvedMinutes: number | null;
  /** Null when the reader may not see timesheet days (review M1). */
  headcount: number | null;
  /** Null when the reader may not see invoices (review M1). */
  revenueKobo: Kobo | null;
}

/** Which bases the reader may see; a hidden basis's sites are not listed. */
export interface BasisShown {
  hours: boolean;
  revenue: boolean;
}

export const ALL_BASES_SHOWN: BasisShown = { hours: true, revenue: true };

export function basisShown(shown: BasisShown, basis: OverheadBasis): boolean {
  return basis === "revenue" ? shown.revenue : shown.hours;
}

/** A part of a month's overhead pool. */
export interface PoolPart {
  month: Month;
  source: "cost" | "office_labour";
  /** The cost's category; null for office labour. */
  categoryId: string | null;
  amountKobo: Kobo;
}

export interface OverheadSiteShare extends SiteBasis {
  /** Null ("not shown") when any part of the month's pool uses a basis hidden from the reader. */
  amountKobo: Kobo | null;
}

export interface OverheadMonth {
  month: Month;
  costKobo: Kobo;
  officeLabourKobo: Kobo;
  poolKobo: Kobo;
  /** The parts of the pool by basis, and whether any site took them. */
  pools: { basis: OverheadBasis; amountKobo: Kobo; allocated: boolean; shown: boolean }[];
  unallocatedKobo: Kobo;
  /** The parts of the pool whose basis is hidden from the reader: never shared on a guess. */
  notShownKobo: Kobo;
  /** True when the site shares are not shown (some basis is hidden). */
  sharesHidden: boolean;
  /** Every client site with a basis that month, in id order; shares may be ₦0. */
  sites: OverheadSiteShare[];
}

function weightOf(site: SiteBasis, basis: OverheadBasis): bigint {
  switch (basis) {
    case "approved_hours":
      return BigInt(Math.max(0, site.approvedMinutes ?? 0));
    case "headcount":
      return BigInt(Math.max(0, site.headcount ?? 0));
    case "revenue":
      return site.revenueKobo !== null && site.revenueKobo > 0n ? site.revenueKobo : 0n;
  }
}

const byId = (a: { siteId: string }, b: { siteId: string }) =>
  a.siteId < b.siteId ? -1 : a.siteId > b.siteId ? 1 : 0;

/**
 * Shares each month's pool across the sites. `months` lists the months to report (each appears,
 * even with nothing in it), in order.
 */
export function allocateOverhead(
  months: readonly Month[],
  parts: readonly PoolPart[],
  bases: readonly SiteBasis[],
  rules: readonly OverheadRule[],
  shown: BasisShown = ALL_BASES_SHOWN,
): OverheadMonth[] {
  return months.map((month) => {
    const monthParts = parts.filter((p) => p.month === month);
    const sites = bases.filter((b) => b.month === month).sort(byId);
    const byBasis = new Map<OverheadBasis, Kobo[]>();
    for (const part of monthParts) {
      const basis = basisOn(rules, part.categoryId, month);
      const list = byBasis.get(basis);
      if (list) list.push(part.amountKobo);
      else byBasis.set(basis, [part.amountKobo]);
    }
    const shares = sites.map(() => 0n);
    const pools: OverheadMonth["pools"] = [];
    let unallocatedKobo = 0n;
    let notShownKobo = 0n;
    for (const basis of OVERHEAD_BASES) {
      const amounts = byBasis.get(basis);
      if (!amounts) continue;
      const amountKobo = sumKobo(amounts);
      if (!basisShown(shown, basis)) {
        notShownKobo += amountKobo;
        pools.push({ basis, amountKobo, allocated: false, shown: false });
        continue;
      }
      const weights = sites.map((s) => weightOf(s, basis));
      const allocated = amountKobo !== 0n && weights.some((w) => w > 0n);
      if (allocated) {
        allocateKobo(amountKobo, weights).forEach((share, i) => {
          shares[i] = (shares[i] ?? 0n) + share;
        });
      } else {
        unallocatedKobo += amountKobo;
      }
      pools.push({ basis, amountKobo, allocated, shown: true });
    }
    const costKobo = sumKobo(
      monthParts.filter((p) => p.source === "cost").map((p) => p.amountKobo),
    );
    const officeLabourKobo = sumKobo(
      monthParts.filter((p) => p.source === "office_labour").map((p) => p.amountKobo),
    );
    return {
      month,
      costKobo,
      officeLabourKobo,
      poolKobo: costKobo + officeLabourKobo,
      pools,
      unallocatedKobo,
      notShownKobo,
      sharesHidden: notShownKobo !== 0n,
      sites: sites.map((s, i) => ({
        ...s,
        amountKobo: notShownKobo !== 0n ? null : (shares[i] ?? 0n),
      })),
    };
  });
}
