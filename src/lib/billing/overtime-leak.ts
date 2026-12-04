import type { Kobo } from "@/lib/money";

import { priceWork, type PricingRateCard, type PricingWorkUnit } from "./pricing";

/**
 * Overtime leak (docs/LIRA.md L2.10, decision 24; owner's answer 3: minutes and naira): overtime
 * the company pays its workers (approved Work Units' `ot_minutes`) that no standing invoice line
 * bills the client for, by site and month, with why.
 *
 * Each approved Work Unit with overtime is one of:
 * - `billed`: a standing invoice source bills its overtime (a draft or a posted invoice);
 * - `fixed_fee_contract`: its contract bills a fixed monthly fee or by the job, so the billing
 *   engine never bills time on it (no naira value: there is no overtime rate to price it);
 * - `no_ot_rate`: the rate card in force on its work date has no overtime rate for its post (or no
 *   rate line at all), so invoicing leaves the overtime out (no naira value, for the same reason);
 * - `credited_bill_again`: it was on a posted invoice that a credit note credited with "bill
 *   again", and it isn't on a new invoice yet;
 * - `invoiced_without_overtime`: its normal time is on a standing invoice line but its overtime is
 *   on none, although the rate card has an overtime rate (rare: it can't be billed again from
 *   Unbilled until that invoice is credited);
 * - `not_invoiced`: approved, not on any invoice yet (it waits on Unbilled).
 *
 * The naira value is the billing engine's own price (`priceWork`, the overtime line at the line's
 * overtime rate in force on the work date, minutes × rate ÷ 60 rounded once per line), worked out
 * per site, month and reason, exactly as an invoice would bill it. Lira never prices anything.
 * Pure: no database, no clock.
 */

export const LEAK_REASONS = [
  "fixed_fee_contract",
  "no_ot_rate",
  "credited_bill_again",
  "invoiced_without_overtime",
  "not_invoiced",
] as const;
export type LeakReason = (typeof LEAK_REASONS)[number];

export const LEAK_REASON_LABELS: Record<LeakReason, string> = {
  fixed_fee_contract: "Contract bills a fixed fee or by the job, not time",
  no_ot_rate: "Rate card has no overtime rate",
  credited_bill_again: "Credited with bill again, not invoiced again yet",
  invoiced_without_overtime: "Invoiced without its overtime",
  not_invoiced: "Not invoiced yet",
};

export interface LeakUnit {
  id: string;
  contractId: string;
  contractType: "manned_post" | "per_visit" | "fixed_monthly" | "per_job";
  siteId: string;
  siteName: string;
  clientName: string;
  workDate: string;
  /** The post's rate key. */
  role: string;
  band: string;
  unit: "shift" | "hour" | "visit";
  otMinutes: number;
}

/** What the invoice sources say about one Work Unit. */
export interface LeakSources {
  /** A standing source bills its overtime. */
  overtimeStands: boolean;
  /** A standing source bills its normal time. */
  normalStands: boolean;
  /** A source on a posted invoice no longer stands (credited with "bill again"). */
  creditedBillAgain: boolean;
}

export interface LeakContract {
  id: string;
  endDate: string | null;
  rateCards: readonly PricingRateCard[];
}

export interface LeakReasonTotal {
  reason: LeakReason;
  label: string;
  units: number;
  minutes: number;
  /** Null when there is no overtime rate to price it (`fixed_fee_contract`, `no_ot_rate`). */
  valueKobo: string | null;
}

export interface LeakRow {
  site: string;
  client: string;
  month: string;
  /** Overtime minutes on approved Work Units. */
  paidMinutes: number;
  /** Of those, minutes a standing invoice line bills. */
  billedMinutes: number;
  /** paidMinutes − billedMinutes. */
  unbilledMinutes: number;
  reasons: LeakReasonTotal[];
}

export interface OvertimeLeak {
  from: string;
  to: string;
  paidMinutes: number;
  billedMinutes: number;
  unbilledMinutes: number;
  /** The priced part of the unbilled overtime (the reasons with a value), engine-priced. */
  pricedValueKobo: string;
  /** Unbilled minutes with no overtime rate to price them. */
  unpricedMinutes: number;
  byReason: LeakReasonTotal[];
  /** Site-months with unbilled overtime, the most minutes first. */
  rows: LeakRow[];
  /** Site-months beyond the first `limit`. */
  more: number;
}

export const LEAK_ROW_LIMIT = 30;

type Classified = { unit: LeakUnit; reason: LeakReason | "billed" };

function asPricing(u: LeakUnit): PricingWorkUnit {
  // Overtime only: no normal minutes, so the engine prices just the overtime line.
  return {
    id: u.id,
    siteId: u.siteId,
    siteName: u.siteName,
    workDate: u.workDate,
    role: u.role,
    band: u.band,
    unit: u.unit,
    quantityMinutes: 0,
    otMinutes: u.otMinutes,
  };
}

/** Why one unit's overtime is or isn't billed. */
export function classifyLeakUnit(
  unit: LeakUnit,
  sources: LeakSources,
  contract: LeakContract | undefined,
): LeakReason | "billed" {
  if (sources.overtimeStands) return "billed";
  if (unit.contractType === "fixed_monthly" || unit.contractType === "per_job") {
    return "fixed_fee_contract";
  }
  if (!contract) return "no_ot_rate";
  const priced = priceWork([asPricing(unit)], contract.rateCards, {
    id: contract.id,
    endDate: contract.endDate,
  });
  if (priced.lines.length === 0) return "no_ot_rate";
  if (sources.normalStands) return "invoiced_without_overtime";
  if (sources.creditedBillAgain) return "credited_bill_again";
  return "not_invoiced";
}

/** The engine's price of a set of units' overtime, all on one contract. */
function priceOvertime(units: readonly LeakUnit[], contract: LeakContract): Kobo {
  const { lines } = priceWork(units.map(asPricing), contract.rateCards, {
    id: contract.id,
    endDate: contract.endDate,
  });
  return lines.filter((l) => l.unit === "overtime_hour").reduce((sum, l) => sum + l.amountKobo, 0n);
}

const PRICED: ReadonlySet<LeakReason> = new Set([
  "credited_bill_again",
  "invoiced_without_overtime",
  "not_invoiced",
]);

export function overtimeLeak(
  units: readonly LeakUnit[],
  sourcesOf: (unitId: string) => LeakSources,
  contracts: ReadonlyMap<string, LeakContract>,
  period: { from: string; to: string },
  limit = LEAK_ROW_LIMIT,
): OvertimeLeak {
  const classified: Classified[] = units
    .filter((u) => u.otMinutes > 0 && u.workDate >= period.from && u.workDate <= period.to)
    .map((unit) => ({
      unit,
      reason: classifyLeakUnit(unit, sourcesOf(unit.id), contracts.get(unit.contractId)),
    }));

  // Per site and month; inside, per reason; prices per contract so each uses its own cards.
  type Bucket = {
    site: string;
    client: string;
    month: string;
    paid: number;
    billed: number;
    reasons: Map<LeakReason, LeakUnit[]>;
  };
  const buckets = new Map<string, Bucket>();
  for (const { unit, reason } of classified) {
    const month = unit.workDate.slice(0, 7);
    const key = `${unit.siteId}|${month}`;
    const b = buckets.get(key) ?? {
      site: unit.siteName,
      client: unit.clientName,
      month,
      paid: 0,
      billed: 0,
      reasons: new Map(),
    };
    b.paid += unit.otMinutes;
    if (reason === "billed") b.billed += unit.otMinutes;
    else b.reasons.set(reason, [...(b.reasons.get(reason) ?? []), unit]);
    buckets.set(key, b);
  }

  const totals = new Map<LeakReason, { units: number; minutes: number; value: Kobo | null }>();
  let pricedValue = 0n;
  let unpricedMinutes = 0;
  const rows: LeakRow[] = [];
  for (const b of buckets.values()) {
    const reasons: LeakReasonTotal[] = [];
    for (const reason of LEAK_REASONS) {
      const own = b.reasons.get(reason);
      if (!own || own.length === 0) continue;
      const minutes = own.reduce((s, u) => s + u.otMinutes, 0);
      let value: Kobo | null = null;
      if (PRICED.has(reason)) {
        const byContract = new Map<string, LeakUnit[]>();
        for (const u of own)
          byContract.set(u.contractId, [...(byContract.get(u.contractId) ?? []), u]);
        value = 0n;
        for (const [contractId, list] of byContract) {
          value += priceOvertime(list, contracts.get(contractId)!);
        }
        pricedValue += value;
      } else {
        unpricedMinutes += minutes;
      }
      const t = totals.get(reason) ?? {
        units: 0,
        minutes: 0,
        value: PRICED.has(reason) ? 0n : null,
      };
      t.units += own.length;
      t.minutes += minutes;
      if (t.value !== null && value !== null) t.value += value;
      totals.set(reason, t);
      reasons.push({
        reason,
        label: LEAK_REASON_LABELS[reason],
        units: own.length,
        minutes,
        valueKobo: value === null ? null : value.toString(),
      });
    }
    if (reasons.length === 0) continue;
    rows.push({
      site: b.site,
      client: b.client,
      month: b.month,
      paidMinutes: b.paid,
      billedMinutes: b.billed,
      unbilledMinutes: b.paid - b.billed,
      reasons,
    });
  }
  rows.sort(
    (a, b) =>
      b.unbilledMinutes - a.unbilledMinutes ||
      a.month.localeCompare(b.month) ||
      a.site.localeCompare(b.site, "en"),
  );

  const paid = classified.reduce((s, c) => s + c.unit.otMinutes, 0);
  const billed = classified
    .filter((c) => c.reason === "billed")
    .reduce((s, c) => s + c.unit.otMinutes, 0);
  return {
    from: period.from,
    to: period.to,
    paidMinutes: paid,
    billedMinutes: billed,
    unbilledMinutes: paid - billed,
    pricedValueKobo: pricedValue.toString(),
    unpricedMinutes,
    byReason: LEAK_REASONS.flatMap((reason) => {
      const t = totals.get(reason);
      return t
        ? [
            {
              reason,
              label: LEAK_REASON_LABELS[reason],
              units: t.units,
              minutes: t.minutes,
              valueKobo: t.value === null ? null : t.value.toString(),
            },
          ]
        : [];
    }),
    rows: rows.slice(0, limit),
    more: Math.max(0, rows.length - limit),
  };
}
