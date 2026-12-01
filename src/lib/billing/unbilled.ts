/**
 * The unbilled queue (slice 6.1, docs/PHASE_6.md decisions 2 to 6). Pure: no database, no clock.
 *
 * Unbilled work is a query, never a stored status: the server reads approved, billable Work Units
 * that aren't on a standing invoice line (public.unbilled_inputs), and this module groups them by
 * client, then contract, then billing period (one draft invoice per contract per period), and
 * prices each period with the billing engine. Units with no rate line are held out and listed,
 * never priced. Pending timesheet days on billable posts are valued as an estimate at today's
 * rate card, labelled as one, and never stored.
 *
 * The engine comes from `./engine-contract` until slice 6.0 merges (see that file).
 */

import { roundHalfUp, sumKobo, type Kobo } from "@/lib/money";
import { normaliseKeyPart, rateCardInForce, STANDARD_BAND, type RateUnit } from "@/lib/rate-cards";

import {
  billingPeriods,
  daysBetween,
  formatRange,
  invoiceTotals,
  keyLabel,
  priceFixedPeriod,
  priceWorkUnits,
  VAT_RATE_V1,
  type BillingFrequency,
  type BillingPeriod,
  type ClientTax,
  type ContractType,
  type EngineRateCard,
  type EngineWorkUnit,
  type HeldOut,
  type InvoiceTotals,
  type PricedLine,
} from "./engine-contract";

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

export interface UnbilledContract {
  id: string;
  clientId: string;
  clientName: string;
  clientTax: ClientTax;
  reference: string;
  name: string;
  type: ContractType;
  billingFrequency: BillingFrequency;
  startDate: string;
  goLiveDate: string;
  endDate: string | null;
  vatApplies: boolean;
  sites: { id: string; name: string }[];
  /** Fixed-monthly day ranges already on a standing invoice line (none until 6.2). */
  billedRanges: BillingPeriod[];
}

export interface UnbilledRateCard extends EngineRateCard {
  contractId: string;
}

export interface UnbilledUnit extends EngineWorkUnit {
  contractId: string;
}

/** Pending or disputed days on one contract, site and rate key: counts and sums, never per day. */
export interface PendingGroup {
  contractId: string;
  siteId: string;
  role: string;
  band: string;
  unit: "shift" | "hour" | "visit";
  days: number;
  /** Days with worked minutes (a shift or visit counts only these). */
  daysWithMinutes: number;
  workedMinutes: number;
  otMinutes: number;
}

export interface UnbilledInputs {
  today: string;
  contracts: UnbilledContract[];
  rateCards: UnbilledRateCard[];
  units: UnbilledUnit[];
  pending: PendingGroup[];
}

export interface QueueOptions {
  /** Bill work up to and including this day (today or earlier). */
  upTo: string;
  /** "Bill to today": also bill the running period, cut at `upTo`. */
  billToToday: boolean;
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

export interface DraftPreview {
  contractId: string;
  period: BillingPeriod;
  periodLabel: string;
  lines: (PricedLine & {
    workUnitCount: number;
    firstDate: string | null;
    lastDate: string | null;
  })[];
  totals: InvoiceTotals;
}

/** Why a unit isn't priced: the engine's reasons, and work dated before the contract went live. */
export type HeldOutReason = HeldOut["reason"] | "before_go_live";

export interface HeldOutGroup {
  reason: HeldOutReason;
  /** "Guard · Night" */
  label: string;
  unit: RateUnit;
  dates: string[];
  count: number;
  workUnitIds: string[];
}

export interface ContractQueue {
  id: string;
  reference: string;
  name: string;
  type: ContractType;
  billingFrequency: BillingFrequency;
  vatApplies: boolean;
  siteNames: string[];
  drafts: DraftPreview[];
  /** Units not priced: no rate line that day, or dated after the contract's end. */
  heldOut: HeldOutGroup[];
  /** Units billed without their overtime: the line has no overtime rate. */
  overtimeNotBilled: HeldOutGroup[];
  /** Fixed-monthly days with no monthly rate. */
  rateGaps: BillingPeriod[];
}

export interface ClientQueue {
  clientId: string;
  clientName: string;
  contracts: ContractQueue[];
  invoiceCount: number;
  subtotalKobo: Kobo;
  vatKobo: Kobo;
  totalKobo: Kobo;
  /** Days since the end of the oldest period waiting to be billed. */
  ageDays: number;
}

export interface PendingEstimate {
  /** Pending or disputed days with minutes on billable posts, up to the chosen day. */
  days: number;
  /** An estimate at today's rate card. Never stored. */
  estimateKobo: Kobo;
  /** Days with no rate line today, so not in the estimate. */
  unpricedDays: number;
}

export interface UnbilledQueue {
  upTo: string;
  billToToday: boolean;
  clients: ClientQueue[];
  invoiceCount: number;
  subtotalKobo: Kobo;
  vatKobo: Kobo;
  totalKobo: Kobo;
  heldOutCount: number;
  pending: PendingEstimate;
}

/** A card waiting longer than this many days gets the filled age dot. */
export const AGE_WARNING_DAYS = 7;

// ---------------------------------------------------------------------------
// Building the queue
// ---------------------------------------------------------------------------

interface Held {
  workUnitId: string;
  reason: HeldOutReason;
}

function groupHeldOut(
  held: readonly Held[],
  unitsById: ReadonlyMap<string, UnbilledUnit>,
  reasons: readonly HeldOutReason[],
): HeldOutGroup[] {
  const groups = new Map<string, HeldOutGroup>();
  for (const h of held) {
    if (!reasons.includes(h.reason)) continue;
    const unit = unitsById.get(h.workUnitId);
    if (!unit) continue;
    const band = normaliseKeyPart(unit.band) || STANDARD_BAND;
    const key = `${h.reason}|${normaliseKeyPart(unit.role)}|${band}|${unit.unit}`;
    const group = groups.get(key) ?? {
      reason: h.reason,
      label: keyLabel(unit.role, unit.band),
      unit: unit.unit,
      dates: [],
      count: 0,
      workUnitIds: [],
    };
    group.count += unit.kind === "job" ? (unit.quantity ?? 1) : 1;
    group.workUnitIds.push(unit.id);
    if (!group.dates.includes(unit.workDate)) group.dates.push(unit.workDate);
    groups.set(key, group);
  }
  return [...groups.values()].map((g) => ({ ...g, dates: [...g.dates].sort() }));
}

function periodOf(periods: readonly BillingPeriod[], date: string): BillingPeriod | null {
  return periods.find((p) => p.from <= date && date <= p.to) ?? null;
}

function lineDates(line: PricedLine, unitsById: ReadonlyMap<string, UnbilledUnit>) {
  const dates = line.sources
    .flatMap((s) => (s.kind === "work_unit" ? [unitsById.get(s.workUnitId)?.workDate] : []))
    .filter((d): d is string => typeof d === "string")
    .sort();
  return {
    workUnitCount: line.sources.filter((s) => s.kind === "work_unit").length,
    firstDate: dates[0] ?? null,
    lastDate: dates[dates.length - 1] ?? null,
  };
}

/** Groups and prices the unbilled work. */
export function buildUnbilledQueue(inputs: UnbilledInputs, options: QueueOptions): UnbilledQueue {
  const { upTo, billToToday } = options;
  const unitsById = new Map(inputs.units.map((u) => [u.id, u]));
  const clients = new Map<string, ClientQueue>();
  let heldOutCount = 0;

  for (const contract of inputs.contracts) {
    const cards = inputs.rateCards.filter((c) => c.contractId === contract.id);
    const siteNames = new Map(contract.sites.map((s) => [s.id, s.name]));
    const siteName = (id: string) => siteNames.get(id) ?? "Site";
    const periods = billingPeriods(contract, upTo, billToToday);
    const units = inputs.units.filter((u) => u.contractId === contract.id);
    const drafts: DraftPreview[] = [];
    const held: Held[] = [];
    const rateGaps: BillingPeriod[] = [];
    // Work outside the contract's dates falls in no billing period: list it, never drop it.
    for (const unit of units) {
      if (unit.workDate < contract.goLiveDate) {
        held.push({ workUnitId: unit.id, reason: "before_go_live" });
      } else if (contract.endDate !== null && unit.workDate > contract.endDate) {
        held.push({ workUnitId: unit.id, reason: "after_contract_end" });
      }
    }
    let oldestWork: string | null = null;

    for (const period of periods) {
      let lines: PricedLine[] = [];
      if (contract.type === "fixed_monthly") {
        // Fixed-monthly contracts bill by month, not by unit (their units aren't billable).
        const label = contract.sites.map((s) => s.name).join(", ") || contract.name;
        const fixed = priceFixedPeriod(contract, cards, period, label, contract.billedRanges);
        lines = fixed.lines;
        rateGaps.push(...fixed.gaps);
      } else {
        const inPeriod = units.filter((u) => periodOf([period], u.workDate) !== null);
        if (inPeriod.length === 0) continue;
        for (const u of inPeriod) {
          if (oldestWork === null || u.workDate < oldestWork) oldestWork = u.workDate;
        }
        const priced = priceWorkUnits(inPeriod, cards, contract, period, siteName);
        lines = priced.lines;
        held.push(...priced.heldOut);
      }
      if (lines.length === 0) continue;
      drafts.push({
        contractId: contract.id,
        period,
        periodLabel: formatRange(period.from, period.to),
        lines: lines.map((l) => ({ ...l, ...lineDates(l, unitsById) })),
        totals: invoiceTotals(
          lines,
          { applies: contract.vatApplies, rateBps: VAT_RATE_V1.rateBps },
          contract.clientTax,
        ),
      });
    }

    const heldOut = groupHeldOut(held, unitsById, [
      "no_rate_line",
      "after_contract_end",
      "before_go_live",
    ]);
    const overtimeNotBilled = groupHeldOut(held, unitsById, ["no_ot_rate"]);
    heldOutCount += heldOut.reduce((s, g) => s + g.workUnitIds.length, 0);
    if (drafts.length === 0 && heldOut.length === 0 && rateGaps.length === 0) continue;

    const entry: ContractQueue = {
      id: contract.id,
      reference: contract.reference,
      name: contract.name,
      type: contract.type,
      billingFrequency: contract.billingFrequency,
      vatApplies: contract.vatApplies,
      siteNames: contract.sites.map((s) => s.name),
      drafts,
      heldOut,
      overtimeNotBilled,
      rateGaps,
    };
    const client = clients.get(contract.clientId) ?? {
      clientId: contract.clientId,
      clientName: contract.clientName,
      contracts: [],
      invoiceCount: 0,
      subtotalKobo: 0n,
      vatKobo: 0n,
      totalKobo: 0n,
      ageDays: 0,
    };
    client.contracts.push(entry);
    client.invoiceCount += drafts.length;
    client.subtotalKobo += sumKobo(drafts.map((d) => d.totals.subtotalKobo));
    client.vatKobo += sumKobo(drafts.map((d) => d.totals.vatKobo));
    client.totalKobo += sumKobo(drafts.map((d) => d.totals.totalKobo));
    // Age from the end of the oldest period waiting; billed on completion, from the oldest work.
    for (const d of drafts) {
      const since =
        contract.billingFrequency === "on_completion" && oldestWork !== null
          ? oldestWork
          : d.period.to;
      client.ageDays = Math.max(client.ageDays, Math.max(0, daysBetween(since, inputs.today)));
    }
    clients.set(contract.clientId, client);
  }

  const list = [...clients.values()].sort((a, b) => a.clientName.localeCompare(b.clientName, "en"));
  return {
    upTo,
    billToToday,
    clients: list,
    invoiceCount: list.reduce((s, c) => s + c.invoiceCount, 0),
    subtotalKobo: sumKobo(list.map((c) => c.subtotalKobo)),
    vatKobo: sumKobo(list.map((c) => c.vatKobo)),
    totalKobo: sumKobo(list.map((c) => c.totalKobo)),
    heldOutCount,
    pending: estimatePending(inputs),
  };
}

/**
 * The value of pending timesheet days on billable posts, at today's rate card (the version in
 * force today, or on the contract's last day once it has ended): a shift or visit with minutes at
 * its rate, an hour line by minutes, overtime at the overtime rate where there is one. Worked out
 * as one sum and rounded once. An estimate: never stored, and labelled as one on screen.
 */
export function estimatePending(inputs: UnbilledInputs): PendingEstimate {
  const contracts = new Map(inputs.contracts.map((c) => [c.id, c]));
  // Σ (minutes × rate) for hourly parts, in kobo-minutes; Σ rate for counted parts, in kobo.
  let perMinute = 0n;
  let whole = 0n;
  let unpricedDays = 0;
  let days = 0;
  for (const day of inputs.pending) {
    days += day.days;
    const contract = contracts.get(day.contractId);
    if (!contract) continue;
    const on =
      contract.endDate !== null && contract.endDate < inputs.today
        ? contract.endDate
        : inputs.today;
    const cards = inputs.rateCards.filter((c) => c.contractId === contract.id);
    const card = rateCardInForce(cards, on, contract.endDate);
    const role = normaliseKeyPart(day.role);
    const band = normaliseKeyPart(day.band) || STANDARD_BAND;
    const line =
      card?.lines.find(
        (l) =>
          l.unit === day.unit &&
          normaliseKeyPart(l.role) === role &&
          (normaliseKeyPart(l.band) || STANDARD_BAND) === band,
      ) ?? null;
    if (!line) {
      unpricedDays += day.days;
      continue;
    }
    if (day.unit === "hour") perMinute += BigInt(day.workedMinutes) * line.rateKobo;
    else whole += BigInt(day.daysWithMinutes) * line.rateKobo;
    if (day.otMinutes > 0 && line.otRateKobo !== null) {
      perMinute += BigInt(day.otMinutes) * line.otRateKobo;
    }
  }
  return {
    days,
    estimateKobo: whole + roundHalfUp(perMinute, 60n),
    unpricedDays,
  };
}

// ---------------------------------------------------------------------------
// The period picker
// ---------------------------------------------------------------------------

function monthEndOf(year: number, month: number): string {
  const day = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export interface PeriodChoice {
  value: string;
  label: string;
}

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** "Up to 31 October", "Up to 15 October": month ends and mid-months that have passed, newest first. */
export function periodChoices(today: string, count = 6): PeriodChoice[] {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const out: PeriodChoice[] = [];
  for (let back = 0; out.length < count && back < 24; back += 1) {
    const m = (((month - 1 - back) % 12) + 12) % 12;
    const y = year + Math.floor((month - 1 - back) / 12);
    const end = monthEndOf(y, m + 1);
    const mid = `${y}-${String(m + 1).padStart(2, "0")}-15`;
    const name = MONTH_NAMES[m] ?? "";
    for (const [value, day] of [
      [end, end.slice(8)],
      [mid, "15"],
    ] as const) {
      if (value < today && out.length < count) {
        out.push({ value, label: `Up to ${Number(day)} ${name}` });
      }
    }
  }
  return out;
}

/** The default choice: the latest month end before today. */
export function defaultUpTo(today: string): string {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  return month === 1 ? `${year - 1}-12-31` : monthEndOf(year, month - 1);
}
