/**
 * Slice 7.6: the sample company's margins for Lira's revenue reads (tests/unit/lira/revenue.test.ts
 * and the recorded replays in fixtures/lira/recordings/revenue.json). Coastline Security, June to
 * November 2026:
 *
 * - Harbour Freight: Tin Can Gate and Tin Can Yard on CTR-0203 (Night guarding);
 * - Greenfield Foods: Apapa Warehouse 1 on CTR-0301 (Warehouse cleaning);
 * - Head office (an office: its pay is overhead, never a site's labour).
 *
 * In November Tin Can Yard's labour is above its revenue and Apapa Warehouse 1's costs and
 * materials take it below zero; Tin Can Gate makes money. An operations manager sees labour only
 * as site totals: Tin Can Yard has 2 people (not shown) and the office pay is hidden, so no
 * overhead share. An admin sees no pay at all.
 */

import type { Kobo } from "@/lib/money";
import type { Month } from "@/lib/revenue/costs";
import type { LabourTotalReason, MarginPart, Measure } from "@/lib/revenue/margins";
import type { MarginNames, MarginsResult, MarginsSeen } from "@/server/revenue/margins";

export const HARBOUR = "00000000-0000-4000-8000-00000000a7c1";
export const GREENFIELD = "00000000-0000-4000-8000-00000000a7c2";
export const GATE = "00000000-0000-4000-8000-00000000a751";
export const YARD = "00000000-0000-4000-8000-00000000a752";
export const APAPA = "00000000-0000-4000-8000-00000000a753";
export const HEAD_OFFICE = "00000000-0000-4000-8000-00000000a754";
export const NIGHT = "00000000-0000-4000-8000-00000000a7d1";
export const CLEANING = "00000000-0000-4000-8000-00000000a7d2";

export const NAMES: MarginNames = {
  sites: new Map([
    [GATE, { name: "Tin Can Gate", clientId: HARBOUR, office: false }],
    [YARD, { name: "Tin Can Yard", clientId: HARBOUR, office: false }],
    [APAPA, { name: "Apapa Warehouse 1", clientId: GREENFIELD, office: false }],
    [HEAD_OFFICE, { name: "Head office", clientId: null, office: true }],
  ]),
  clients: new Map([
    [HARBOUR, "Harbour Freight"],
    [GREENFIELD, "Greenfield Foods"],
  ]),
  contracts: new Map([
    [NIGHT, { name: "Night guarding", clientId: HARBOUR }],
    [CLEANING, { name: "Warehouse cleaning", clientId: GREENFIELD }],
  ]),
  workers: new Map(),
  categories: new Map(),
  items: new Map(),
  stores: new Map(),
  costs: new Map(),
};

/** Naira as kobo. */
const n = (naira: number): Kobo => BigInt(naira) * 100n;

interface SiteMonth {
  site: string;
  contract: string;
  client: string;
  revenue: number;
  labour: number;
  /** Workers in the site's total, for the operations manager's rule. */
  workers: number;
  costs: number;
  materials: number;
  overhead: number;
}

/** November 2026, and the five months before it scaled from it (older months earned less). */
const NOVEMBER: SiteMonth[] = [
  {
    site: GATE,
    contract: NIGHT,
    client: HARBOUR,
    revenue: 4_500_000,
    labour: 3_200_000,
    workers: 8,
    costs: 300_000,
    materials: 50_000,
    overhead: 400_000,
  },
  {
    site: YARD,
    contract: NIGHT,
    client: HARBOUR,
    revenue: 1_200_000,
    labour: 1_350_000,
    workers: 2,
    costs: 0,
    materials: 20_000,
    overhead: 150_000,
  },
  {
    site: APAPA,
    contract: CLEANING,
    client: GREENFIELD,
    revenue: 2_000_000,
    labour: 1_400_000,
    workers: 6,
    costs: 450_000,
    materials: 250_000,
    overhead: 250_000,
  },
];

export const MONTHS: Month[] = [
  "2026-06-01",
  "2026-07-01",
  "2026-08-01",
  "2026-09-01",
  "2026-10-01",
  "2026-11-01",
];

/** Each month's figures: November's, with revenue lower by ₦100,000 a month before it. */
function monthRows(month: Month): SiteMonth[] {
  const back = MONTHS.length - 1 - MONTHS.indexOf(month);
  return NOVEMBER.map((r) => ({ ...r, revenue: r.revenue - back * 100_000 }));
}

const SEE_ALL: MarginsSeen = { revenue: true, labour: "full", costs: true, materials: true };

export function seenFor(role: "owner" | "finance" | "ops_manager" | "admin"): MarginsSeen {
  if (role === "ops_manager") return { ...SEE_ALL, labour: "totals" };
  if (role === "admin") return { ...SEE_ALL, labour: "none" };
  return SEE_ALL;
}

function hiddenOf(seen: MarginsSeen): Set<Measure> {
  const hidden = new Set<Measure>();
  if (!seen.revenue) hidden.add("revenue");
  if (seen.labour === "none") hidden.add("labour");
  if (!seen.costs) hidden.add("costs");
  if (!seen.materials) hidden.add("materials");
  if (!seen.costs || seen.labour === "none") hidden.add("overhead");
  return hidden;
}

function part(
  month: Month,
  measure: Measure,
  r: SiteMonth,
  amountKobo: Kobo | null,
  ref: MarginPart["ref"],
): MarginPart {
  return {
    month,
    measure,
    siteId: r.site,
    contractId: r.contract,
    clientId: r.client,
    amountKobo,
    estimate: false,
    ref,
  };
}

/** The margins of `from`..`to` as a role with `seen` reads them (what `loadMargins` gives). */
export function sampleMargins(seen: MarginsSeen, from: Month, to: Month): MarginsResult {
  const months = MONTHS.filter((m) => m >= from && m <= to);
  const hidden = hiddenOf(seen);
  const parts: MarginPart[] = [];
  for (const month of months) {
    for (const r of monthRows(month)) {
      const k = `${month}|${r.site}`;
      if (seen.revenue) {
        parts.push(
          part(month, "revenue", r, n(r.revenue), {
            kind: "revenue",
            key: `r|${k}`,
            source: "invoice",
            invoiceId: "00000000-0000-4000-8000-00000000a7e1",
            invoiceNumber: "INV-0042",
            creditNoteNumber: null,
            description: "Guarding",
          }),
        );
      }
      if (seen.labour === "full") {
        parts.push(
          part(month, "labour", r, n(r.labour), {
            kind: "labour",
            key: `l|${k}`,
            workerId: "00000000-0000-4000-8000-00000000a7f1",
            bucket: "site",
            minutes: 0,
            periodStart: month,
          }),
        );
      } else if (seen.labour === "totals") {
        const reason: LabourTotalReason | null = r.workers < 3 ? "few_workers" : null;
        parts.push({
          ...part(month, "labour", r, reason ? null : n(r.labour), {
            kind: "labour_total",
            key: `t|${k}`,
            bucket: "site",
            reason,
            partial: false,
          }),
          contractId: null,
        });
      }
      if (seen.costs && r.costs > 0) {
        parts.push(
          part(month, "costs", r, n(r.costs), {
            kind: "cost",
            key: `c|${k}`,
            entryId: "00000000-0000-4000-8000-00000000a7f2",
            originalId: "00000000-0000-4000-8000-00000000a7f2",
            categoryId: "00000000-0000-4000-8000-00000000a7f3",
            tagKind: "site",
            tagId: r.site,
          }),
        );
      }
      if (seen.materials) {
        parts.push(
          part(month, "materials", r, n(r.materials), {
            kind: "materials",
            key: `m|${k}`,
            movementId: "00000000-0000-4000-8000-00000000a7f4",
            movementKind: "issue",
            itemId: "00000000-0000-4000-8000-00000000a7f5",
            storeId: "00000000-0000-4000-8000-00000000a7f6",
            qtyMilli: 1000n,
            date: month,
          }),
        );
      }
      if (!hidden.has("overhead")) {
        // The pool holds office pay: an ops manager doesn't see it, so no share is shown.
        const officeHidden = seen.labour !== "full";
        parts.push(
          part(month, "overhead", r, officeHidden ? null : n(r.overhead), {
            kind: "overhead",
            key: `o|${k}`,
            shared: true,
            reason: officeHidden ? "office_pay_hidden" : null,
            partial: false,
          }),
        );
      }
    }
  }
  return {
    fromMonth: from,
    toMonth: to,
    months,
    seen,
    hidden,
    parts,
    names: NAMES,
    offices: new Map(),
    unpricedWorkers: 0,
    unpriced: [],
  };
}
