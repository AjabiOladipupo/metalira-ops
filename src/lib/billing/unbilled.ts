/**
 * The unbilled queue (slice 6.1, docs/PHASE_6.md decisions 2 to 6). Pure: no database, no clock.
 *
 * Ready to bill is a query, never a stored status: the server reads approved, billable Work Units
 * that aren't on a standing invoice line (public.unbilled_inputs), and this module groups them by
 * client, then contract, then billing period (one draft invoice per contract per period), and
 * prices each period with the billing engine (slice 6.0, src/lib/billing/). Units with no rate
 * line are held out and listed, never priced. Pending timesheet days on billable posts are valued
 * as an estimate at today's rate card, labelled as one, and never stored.
 */

import { addDays } from "@/lib/dates";
import { roundHalfUp, sumKobo, type Kobo } from "@/lib/money";
import { visibleSiteNames } from "@/lib/no-fixed-site";
import { normaliseKeyPart, rateCardInForce, STANDARD_BAND, type RateUnit } from "@/lib/rate-cards";

import {
  billingPeriods,
  daysBetweenInclusive,
  periodContaining,
  type BillingFrequency,
  type BillingPeriod,
} from "./periods";
import {
  formatPeriod,
  priceFixedMonthly,
  priceWork,
  type HeldOut,
  type PricedLine,
  type PricingRateCard,
  type PricingWorkUnit,
} from "./pricing";
import { milestoneLinesFor, type BillableMilestone } from "./milestones";
import { costLinesFor, type RebillableCost, type RebillTermsVersion } from "./rebill";
import { invoiceTotals, type ClientTax, type InvoiceTotals } from "./totals";
import { resolveVatTreatment, type ContractVatTreatment, type VatRegistration } from "./vat";

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

export type ContractType = "manned_post" | "per_visit" | "fixed_monthly" | "per_job";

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
  vatTreatment: ContractVatTreatment;
  sites: { id: string; name: string }[];
  /** Fixed-monthly day ranges already on a standing invoice line (none until 6.2). */
  billedRanges: BillingPeriod[];
}

export interface UnbilledRateCard extends PricingRateCard {
  contractId: string;
}

export interface UnbilledUnit {
  id: string;
  contractId: string;
  siteId: string;
  kind: "shift_post" | "job";
  workDate: string;
  unit: "shift" | "hour" | "visit" | "job";
  /** Worked minutes, without overtime (shift work); 0 for a job. */
  quantityMinutes: number;
  otMinutes: number;
  /** A job's quantity; null for shift work. */
  quantity: number | null;
  /** The post's role and band, or the job's rate key. */
  role: string;
  band: string;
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
  /** The company's VAT registration and the VAT rate in force today. */
  vat: VatRegistration & { rateBps: number };
  contracts: UnbilledContract[];
  rateCards: UnbilledRateCard[];
  units: UnbilledUnit[];
  pending: PendingGroup[];
  /** Slice 6.2: draft invoices waiting to be posted. */
  openDrafts?: number;
  /**
   * Slice 7.4: rebillable costs and materials issued (private.rebillable_cost_inputs) and the
   * contracts' rebill terms. Left out by callers that don't read them (fixtures keep their hashes).
   */
  rebill?: { costs: RebillableCost[]; terms: RebillTermsVersion[] };
  /**
   * Slice 8.5: approved phase reviews' milestones not on a standing invoice line
   * (private.billable_milestone_inputs). Left out by callers that don't read them.
   */
  milestones?: BillableMilestone[];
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
export type HeldOutReason =
  | HeldOut["reason"]
  | "before_go_live"
  /** Overtime only (no normal minutes) on a line with no overtime rate: nothing bills. */
  | "overtime_only_no_rate"
  /** Worked and overtime minutes over 24 hours: the timesheet needs correcting. */
  | "minutes_over_a_day";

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
  /** Slice 13.7: false while the contract has no rate card at all ("No rate agreed yet"). */
  ratesAgreed: boolean;
  siteNames: string[];
  drafts: DraftPreview[];
  /** Units not priced: no rate line that day, or dated outside the contract's dates. */
  heldOut: HeldOutGroup[];
  /** Units billed for their normal time only: the line has no overtime rate. Not unbilled work. */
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
  /** Work Units not priced (never counts a unit billed without its overtime). */
  heldOutCount: number;
  /** The VAT rate in force today, for the summary's label. */
  vatRateBps: number;
  pending: PendingEstimate;
  /** Slice 6.2: draft invoices waiting to be posted. */
  openDrafts: number;
  /** Slice 7.4: rebillable costs that can't be billed yet, each with why. */
  waitingCosts: RebillableCost[];
  /** Slice 8.5: approved milestones that can't be billed yet, each with why. */
  waitingMilestones: BillableMilestone[];
  /**
   * Slice 8.7 (review L1): milestones back in the queue after their line was credited in full,
   * which an owner, a super admin or Finance may keep off invoices.
   */
  returnedMilestones: BillableMilestone[];
}

/** A card waiting longer than this many days gets the filled age dot. */
export const AGE_WARNING_DAYS = 7;

// ---------------------------------------------------------------------------
// Building the queue
// ---------------------------------------------------------------------------

export interface Held {
  workUnitId: string;
  reason: HeldOutReason;
}

/** "Guard · Night", or "Guard" for the standard band. */
export function keyLabel(role: string, band: string): string {
  const b = normaliseKeyPart(band);
  return b === "" || b === STANDARD_BAND ? role.trim() : `${role.trim()} · ${band.trim()}`;
}

export function groupHeldOut(
  held: readonly Held[],
  unitsById: ReadonlyMap<string, UnbilledUnit>,
  reasons: readonly HeldOutReason[],
): HeldOutGroup[] {
  const groups = new Map<string, HeldOutGroup>();
  const seen = new Set<string>();
  for (const h of held) {
    if (!reasons.includes(h.reason)) continue;
    // A unit held out twice for one reason (outside the contract, then by the engine) counts once.
    const once = `${h.reason}|${h.workUnitId}`;
    if (seen.has(once)) continue;
    seen.add(once);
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

export function lineDates(line: PricedLine, unitsById: ReadonlyMap<string, UnbilledUnit>) {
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

/** The contract's periods up to `upTo`; with "Bill to today", the running one cut at `upTo`. */
function periodsFor(contract: UnbilledContract, upTo: string, billToToday: boolean) {
  const periods = billingPeriods(contract, upTo);
  if (billToToday) {
    const running = periodContaining(contract, upTo);
    const last = periods[periods.length - 1];
    if (running && (!last || running.from > last.to))
      periods.push({ from: running.from, to: upTo });
  }
  return periods;
}

/** `period` less the days already billed. */
function unbilledParts(period: BillingPeriod, billed: readonly BillingPeriod[]): BillingPeriod[] {
  const parts: BillingPeriod[] = [];
  let from = period.from;
  const sorted = [...billed].sort((a, b) => (a.from < b.from ? -1 : 1));
  for (const range of sorted) {
    if (range.to < from || range.from > period.to) continue;
    if (range.from > from) parts.push({ from, to: addDays(range.from, -1) });
    from = addDays(range.to, 1);
  }
  if (from <= period.to) parts.push({ from, to: period.to });
  return parts;
}

/**
 * Prices one period's units, a call per rate card version in force inside it, so each line's
 * description names the days its version covers ("1–15 Oct", "16–31 Oct").
 */
function pricePeriod(
  units: readonly UnbilledUnit[],
  cards: readonly UnbilledRateCard[],
  contract: UnbilledContract,
  period: BillingPeriod,
  siteName: (id: string) => string,
) {
  const byCard = new Map<string, { card: UnbilledRateCard | null; units: PricingWorkUnit[] }>();
  for (const u of units) {
    const card = rateCardInForce(cards, u.workDate, contract.endDate);
    const key = card?.id ?? "";
    const group = byCard.get(key) ?? { card, units: [] };
    group.units.push({
      id: u.id,
      siteId: u.siteId,
      siteName: siteName(u.siteId),
      workDate: u.workDate,
      role: u.role,
      band: u.band,
      unit: u.unit,
      quantityMinutes: u.quantityMinutes,
      otMinutes: u.otMinutes,
      ...(u.quantity !== null ? { quantity: u.quantity } : {}),
    });
    byCard.set(key, group);
  }
  const ordered = [...byCard.values()].sort((a, b) =>
    (a.card?.effectiveFrom ?? "") < (b.card?.effectiveFrom ?? "") ? -1 : 1,
  );
  const lines: PricedLine[] = [];
  const heldOut: HeldOut[] = [];
  for (const { card, units: group } of ordered) {
    const span = card
      ? {
          from: card.effectiveFrom > period.from ? card.effectiveFrom : period.from,
          to:
            card.effectiveTo !== null && card.effectiveTo < period.to
              ? card.effectiveTo
              : period.to,
        }
      : period;
    const priced = priceWork(group, cards, { id: contract.id, endDate: contract.endDate }, span);
    lines.push(...priced.lines);
    heldOut.push(...priced.heldOut);
  }
  return { lines, heldOut };
}

/** What one contract's period prices to (slice 6.2 drafts one invoice from it). */
export interface PeriodPricing {
  lines: PricedLine[];
  /** Units held out or billed without their overtime, with why. */
  held: Held[];
  /** Fixed-monthly days with no monthly rate. */
  rateGaps: BillingPeriod[];
  /** The earliest work date priced or held, for the queue's age. */
  oldestWork: string | null;
}

/**
 * Prices one billing period of one contract: a fixed-monthly contract by its days less those
 * already billed, any other by its units dated inside the period (`units` are the contract's
 * units that can be priced: none over 24 hours). The queue (6.1) and the drafts (6.2) both use
 * it, so a draft is exactly what the queue showed.
 */
export function priceContractPeriod(
  contract: UnbilledContract,
  cards: readonly UnbilledRateCard[],
  units: readonly UnbilledUnit[],
  period: BillingPeriod,
  siteName: (id: string) => string,
): PeriodPricing {
  const lines: PricedLine[] = [];
  const held: Held[] = [];
  const rateGaps: BillingPeriod[] = [];
  let oldestWork: string | null = null;
  if (contract.type === "fixed_monthly") {
    // Fixed-monthly contracts bill by month, not by unit (their units aren't billable).
    for (const part of unbilledParts(period, contract.billedRanges)) {
      const fixed = priceFixedMonthly({ id: contract.id, endDate: contract.endDate }, cards, part);
      lines.push(...fixed.lines);
      rateGaps.push(
        ...fixed.unpriced
          .filter((u) => u.reason === "no_rate_card" || u.reason === "no_month_line")
          .map((u) => ({ from: u.from, to: u.to })),
      );
    }
    return { lines, held, rateGaps, oldestWork };
  }
  const inPeriod = units.filter((u) => period.from <= u.workDate && u.workDate <= period.to);
  if (inPeriod.length === 0) return { lines, held, rateGaps, oldestWork };
  for (const u of inPeriod) {
    if (oldestWork === null || u.workDate < oldestWork) oldestWork = u.workDate;
  }
  const byId = new Map(inPeriod.map((u) => [u.id, u]));
  const priced = pricePeriod(inPeriod, cards, contract, period, siteName);
  lines.push(...priced.lines);
  for (const h of priced.heldOut) {
    const unit = byId.get(h.workUnitId);
    // Overtime only, with no overtime rate: nothing of the day bills, so it is held out.
    const overtimeOnly =
      h.reason === "no_ot_rate" && unit !== undefined && unit.quantityMinutes === 0;
    held.push({
      workUnitId: h.workUnitId,
      reason: overtimeOnly ? "overtime_only_no_rate" : h.reason,
    });
  }
  return { lines, held, rateGaps, oldestWork };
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
    const periods = periodsFor(contract, upTo, billToToday);
    const units = inputs.units.filter((u) => u.contractId === contract.id);
    const drafts: DraftPreview[] = [];
    const held: Held[] = [];
    const rateGaps: BillingPeriod[] = [];
    // VAT as on an invoice issued today (6.2 takes the issue date when it drafts).
    const vat = {
      treatment: resolveVatTreatment({
        registration: inputs.vat,
        issueDate: inputs.today,
        contractTreatment: contract.vatTreatment,
        contractVatApplies: contract.vatApplies,
      }),
      rateBps: inputs.vat.rateBps,
    };
    // Work outside the contract's dates falls in no billing period: list it, never drop it.
    // A day over 24 hours can't be priced (the engine refuses it); list it so one bad day never
    // stops the queue.
    const priceable: UnbilledUnit[] = [];
    for (const unit of units) {
      if (unit.kind !== "job" && unit.quantityMinutes + unit.otMinutes > 1440) {
        held.push({ workUnitId: unit.id, reason: "minutes_over_a_day" });
        continue;
      }
      priceable.push(unit);
      if (unit.workDate < contract.goLiveDate) {
        held.push({ workUnitId: unit.id, reason: "before_go_live" });
      } else if (contract.endDate !== null && unit.workDate > contract.endDate) {
        held.push({ workUnitId: unit.id, reason: "after_contract_end" });
      }
    }
    let oldestWork: string | null = null;

    for (const period of periods) {
      const priced = priceContractPeriod(contract, cards, priceable, period, siteName);
      // Slice 7.4: rebillable costs and materials waiting on the contract in the period, at the
      // markup in force today (the draft takes its issue date).
      const lines = [
        ...priced.lines,
        ...costLinesFor(
          inputs.rebill?.costs ?? [],
          inputs.rebill?.terms ?? [],
          contract.id,
          period,
          inputs.today,
        ),
        // Slice 8.5: approved phase reviews' milestones waiting on the contract in the period.
        ...milestoneLinesFor(inputs.milestones ?? [], contract.id, period),
      ];
      rateGaps.push(...priced.rateGaps);
      held.push(...priced.held);
      if (priced.oldestWork !== null && (oldestWork === null || priced.oldestWork < oldestWork)) {
        oldestWork = priced.oldestWork;
      }
      if (lines.length === 0) continue;
      drafts.push({
        contractId: contract.id,
        period,
        periodLabel: formatPeriod(period),
        lines: lines.map((l) => ({ ...l, ...lineDates(l, unitsById) })),
        totals: invoiceTotals(lines, vat, contract.clientTax),
      });
    }

    const heldOut = groupHeldOut(held, unitsById, [
      "no_rate_line",
      "after_contract_end",
      "before_go_live",
      "overtime_only_no_rate",
      "minutes_over_a_day",
      "no_minutes",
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
      ratesAgreed: cards.length > 0,
      siteNames: visibleSiteNames(contract.sites),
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
      const age = since < inputs.today ? daysBetweenInclusive(since, inputs.today) - 1 : 0;
      client.ageDays = Math.max(client.ageDays, age);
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
    vatRateBps: inputs.vat.rateBps,
    pending: estimatePending(inputs),
    openDrafts: inputs.openDrafts ?? 0,
    waitingCosts: (inputs.rebill?.costs ?? []).filter((c) => c.waitingReason !== null),
    waitingMilestones: (inputs.milestones ?? []).filter((m) => m.waitingReason !== null),
    returnedMilestones: (inputs.milestones ?? []).filter((m) => m.returned === true),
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
