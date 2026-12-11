/**
 * Pricing approved work into invoice lines (slice 6.0; docs/PHASE_6.md decision 4 and
 * "Calculation and matching design" > "Pricing and totals"). Pure: no database, no clock.
 *
 * - Each Work Unit is priced from the rate card version in force on its work date
 *   (`rateCardInForce`, nothing after the contract's end date), joining its role and band to the
 *   rate line by the rate key (`normaliseKeyPart`, never `=` or lower-casing). Never from
 *   contract changes.
 * - Lines group by (site, rate line id, normal or overtime), so every line has one rate, one
 *   rate-card version and one WHT rate. Each line lists its sources.
 * - shift and visit: quantity is the count; amount = count × rate. hour: Σ minutes × rate ÷ 60,
 *   rounded half up once per line. job: Σ quantity × rate. Overtime: Σ OT minutes × the line's
 *   own overtime rate ÷ 60, its own line, rounded once. A unit with overtime on a line with no
 *   overtime rate bills no overtime and is listed as held out (`no_ot_rate`).
 * - month (fixed_monthly): one line per month line per version segment, prorated by calendar
 *   days on the cumulative days of the month (`prorateMonthSlice`), rounded once per line, so
 *   pieces of one month always add up to the monthly rate; a rate change inside the month splits it.
 * - A unit whose key has no line on that day's version, or dated after the contract's end, is not
 *   priced and comes back in `heldOut` with its reason.
 * - Expected WHT per line = amount × the line's WHT rate, rounded half up (half away from zero
 *   on negative lines), on the amount before VAT.
 *
 * The exported types are the contract 6.1 and 6.2 build against (docs/PHASE_6.md); fields are
 * only ever added.
 */

import { formatDate } from "@/lib/dates";
import { applyBps, formatNaira, roundHalfUp, type Kobo } from "@/lib/money";
import { siteSuffix } from "@/lib/no-fixed-site";
import {
  DEFAULT_WHT_BPS,
  normaliseKeyPart,
  rateCardInForce,
  rateKeyId,
  STANDARD_BAND,
  type RateKey,
  type RateLine,
  type ServiceType,
} from "@/lib/rate-cards";

import { daysInMonth, monthSlices, prorateMonthSlice, type BillingPeriod } from "./periods";

// ---------------------------------------------------------------------------
// The contract between the stages (docs/PHASE_6.md)
// ---------------------------------------------------------------------------

export type LineSource =
  | { kind: "work_unit"; workUnitId: string; minutes: number; otMinutes: number }
  | { kind: "fixed_period"; contractId: string; from: string; to: string }
  | {
      kind: "manual";
      reason: string;
      /** Slice 6.0 (the accountant): true for a disbursement that meets the 4 agency conditions. */
      disbursement?: boolean;
    }
  /** FP.5: a deposit invoice's one line, "Advance Deposit for <service>". */
  | { kind: "deposit"; service: string }
  /**
   * FP.5: a final invoice's "Less: deposit, INV-0123" line. `vatKobo` (zero or negative) is the
   * deposit's VAT this deduction takes back off the invoice's VAT.
   */
  | { kind: "deposit_deduction"; depositInvoiceId: string; depositNumber: string; vatKobo: Kobo }
  /**
   * Slice 7.4: a rebilled cost (a cost entry's month or a materials issue), priced at `costKobo`
   * plus `markupBps` (src/lib/billing/rebill.ts).
   */
  | {
      kind: "cost";
      sourceKind: "cost_entry" | "stock_movement";
      costEntryId: string | null;
      stockMovementId: string | null;
      costMonth: string | null;
      siteId: string | null;
      itemDate: string;
      costKobo: Kobo;
      markupBps: number;
    }
  /**
   * Slice 8.5: an approved phase review's milestone, at the amount a person entered
   * (src/lib/billing/milestones.ts).
   */
  | {
      kind: "milestone";
      phaseReviewId: string;
      siteId: string | null;
      approvedOn: string;
      amountKobo: Kobo;
    };

export type PricedLineUnit =
  | "shift"
  | "hour"
  | "visit"
  | "month"
  | "job"
  | "overtime_hour"
  | "manual"
  // FP.5: a deposit invoice's line, and a final invoice's deposit deduction (negative).
  | "deposit"
  | "deposit_deduction"
  // Slice 7.4: a rebilled cost or materials issued.
  | "cost"
  // Slice 8.5: a project milestone.
  | "milestone";

export interface PricedLine {
  /** "Guard · Day shifts, 1–31 Oct 2026 · Apapa Warehouse 3". */
  description: string;
  /** "22 approved shifts". */
  sourceSummary: string;
  /** Null for manual lines. */
  rateLineId: string | null;
  rateCardId: string | null;
  unit: PricedLineUnit;
  /** "22", "1,320 min", "13 of 31 days": display only. */
  quantity: string;
  unitRateKobo: Kobo;
  /** Rounded once; negative only on credit notes. */
  amountKobo: Kobo;
  vatable: boolean;
  serviceType: ServiceType;
  /** 0..2000. */
  whtRateBps: number;
  /** round(amount × bps), half up (half away from zero if negative). */
  expectedWhtKobo: Kobo;
  sources: LineSource[];
}

/**
 * A Work Unit not billed, with why. `no_rate_line`, `after_contract_end` and `no_minutes` units
 * are on no line. A `no_ot_rate` unit IS billed for its normal time (it is in that line's sources)
 * and only its overtime is left out: it is not unbilled work. A `no_minutes` unit is a shift, visit
 * or hour with no normal and no overtime minutes (slice 6.10): nothing of it bills, and it is
 * listed rather than dropped so the timesheet can be checked.
 */
export interface HeldOut {
  workUnitId: string;
  reason: "no_rate_line" | "no_ot_rate" | "after_contract_end" | "no_minutes";
  /** Slice 6.0 addition: the unit's work date, for "No rate for Guard · Night on 14 Oct". */
  workDate: string;
  /** Slice 6.0 addition: the unit's rate key. */
  rateKey: RateKey;
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

/** An approved, billable Work Unit (or recorded job) as 6.1 gathers it. */
export interface PricingWorkUnit {
  id: string;
  siteId: string;
  siteName: string;
  /** ISO date. */
  workDate: string;
  /** The post's role and band (a recorded job's rate key). */
  role: string;
  band: string;
  unit: "shift" | "hour" | "visit" | "job";
  quantityMinutes: number;
  otMinutes: number;
  /** Recorded jobs (6.1): how many; 1 when left out. */
  quantity?: number;
}

export interface PricingRateLine extends RateLine {
  id: string;
}

export interface PricingRateCard {
  id: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  lines: PricingRateLine[];
}

export interface PricingContract {
  id: string;
  /** Null means rolling. */
  endDate: string | null;
}

export interface PricedWork {
  lines: PricedLine[];
  heldOut: HeldOut[];
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "1–31 Oct 2026", "25 Oct – 7 Nov 2026", "28 Dec 2026 – 3 Jan 2027", "14 Oct 2026". */
export function formatPeriod(period: BillingPeriod): string {
  if (period.from === period.to) return formatDate(period.from);
  const [fy, fm, fd] = period.from.split("-").map(Number) as [number, number, number];
  const [ty, tm, td] = period.to.split("-").map(Number) as [number, number, number];
  if (fy === ty && fm === tm) return `${fd}–${td} ${MONTHS[tm - 1]} ${ty}`;
  if (fy === ty) return `${fd} ${MONTHS[fm - 1]} – ${td} ${MONTHS[tm - 1]} ${ty}`;
  return `${formatDate(period.from)} – ${formatDate(period.to)}`;
}

function groupDigits(n: number): string {
  return n.toLocaleString("en-GB");
}

/** 720 as "12 h"; 750 as "12 h 30 min"; 45 as "45 min". */
export function formatMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  if (rest === 0) return `${groupDigits(hours)} h`;
  return `${groupDigits(hours)} h ${rest} min`;
}

function plural(n: number, one: string, many: string): string {
  return `${groupDigits(n)} ${n === 1 ? one : many}`;
}

function roleLabel(line: Pick<RateLine, "role" | "band">): string {
  const band = normaliseKeyPart(line.band);
  return band === "" || band === STANDARD_BAND
    ? line.role.trim()
    : `${line.role.trim()} · ${line.band.trim()}`;
}

const UNIT_WORDS: Record<PricingWorkUnit["unit"], string> = {
  shift: "shifts",
  hour: "hours",
  visit: "visits",
  job: "jobs",
};

// ---------------------------------------------------------------------------
// Work Units
// ---------------------------------------------------------------------------

/** The line with the unit's rate key (role, band and unit, compared as `rateKeyId` does). */
function findLine(card: PricingRateCard, key: RateKey): PricingRateLine | null {
  const id = rateKeyId(key);
  return card.lines.find((line) => rateKeyId(line) === id) ?? null;
}

function spanOf(units: readonly { workDate: string }[]): BillingPeriod {
  let from = units[0]?.workDate ?? "";
  let to = from;
  for (const u of units) {
    if (u.workDate < from) from = u.workDate;
    if (u.workDate > to) to = u.workDate;
  }
  return { from, to };
}

interface Group {
  site: { id: string; name: string };
  card: PricingRateCard;
  line: PricingRateLine;
  lineIndex: number;
  overtime: boolean;
  units: PricingWorkUnit[];
}

function wht(amount: Kobo, bps: number): Kobo {
  return applyBps(amount, bps);
}

function buildWorkLine(group: Group, period: BillingPeriod): PricedLine {
  const { line, card, units, site } = group;
  const label = roleLabel(line);
  const when = formatPeriod(period);
  if (group.overtime) {
    const otRate = line.otRateKobo ?? 0n;
    const minutes = units.reduce((sum, u) => sum + u.otMinutes, 0);
    const amount = applyMinutes(minutes, otRate);
    return {
      description: `${label} overtime, ${when}${siteSuffix(site.name)}`,
      sourceSummary: `${formatMinutes(minutes)} on ${plural(units.length, "approved shift", "approved shifts")}`,
      rateLineId: line.id,
      rateCardId: card.id,
      unit: "overtime_hour",
      quantity: formatMinutes(minutes),
      unitRateKobo: otRate,
      amountKobo: amount,
      vatable: true,
      serviceType: line.serviceType,
      whtRateBps: line.whtRateBps,
      expectedWhtKobo: wht(amount, line.whtRateBps),
      sources: units.map((u) => ({
        kind: "work_unit",
        workUnitId: u.id,
        minutes: 0,
        otMinutes: u.otMinutes,
      })),
    };
  }

  const unit = line.unit as PricingWorkUnit["unit"];
  let amount: Kobo;
  let quantity: string;
  let summary: string;
  if (unit === "hour") {
    const minutes = units.reduce((sum, u) => sum + u.quantityMinutes, 0);
    amount = applyMinutes(minutes, line.rateKobo);
    quantity = `${groupDigits(minutes)} min`;
    summary = `${formatMinutes(minutes)} on ${plural(units.length, "approved shift", "approved shifts")}`;
  } else if (unit === "job") {
    const count = units.reduce((sum, u) => sum + (u.quantity ?? 1), 0);
    amount = BigInt(count) * line.rateKobo;
    quantity = groupDigits(count);
    summary = plural(units.length, "recorded job", "recorded jobs");
  } else {
    amount = BigInt(units.length) * line.rateKobo;
    quantity = groupDigits(units.length);
    summary =
      unit === "visit"
        ? plural(units.length, "approved visit", "approved visits")
        : plural(units.length, "approved shift", "approved shifts");
  }
  return {
    description: `${label} ${UNIT_WORDS[unit]}, ${when}${siteSuffix(site.name)}`,
    sourceSummary: summary,
    rateLineId: line.id,
    rateCardId: card.id,
    unit,
    quantity,
    unitRateKobo: line.rateKobo,
    amountKobo: amount,
    vatable: true,
    serviceType: line.serviceType,
    whtRateBps: line.whtRateBps,
    expectedWhtKobo: wht(amount, line.whtRateBps),
    sources: units.map((u) => ({
      kind: "work_unit",
      workUnitId: u.id,
      minutes: u.quantityMinutes,
      otMinutes: 0,
    })),
  };
}

/** Σ minutes × rate per hour ÷ 60, rounded half up once. */
function applyMinutes(minutes: number, ratePerHour: Kobo): Kobo {
  return roundHalfUp(BigInt(minutes) * ratePerHour, 60n);
}

function validateUnit(u: PricingWorkUnit): void {
  const okMinutes = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 1440;
  if (!okMinutes(u.quantityMinutes) || !okMinutes(u.otMinutes)) {
    throw new RangeError(`Work Unit ${u.id}: minutes must be whole and between 0 and 1440`);
  }
  if (u.quantityMinutes + u.otMinutes > 1440) {
    throw new RangeError(`Work Unit ${u.id}: worked and overtime minutes exceed a day`);
  }
  if (
    u.quantity !== undefined &&
    (!Number.isSafeInteger(u.quantity) || u.quantity < 1 || u.quantity > 1_000_000)
  ) {
    throw new RangeError(`Work Unit ${u.id}: quantity must be a whole number from 1`);
  }
}

/**
 * Prices approved Work Units: the lines and the units held out with their reasons. `period` names
 * the billing period in each line's description (default: the span of the units' dates).
 */
export function priceWork(
  units: readonly PricingWorkUnit[],
  rateCards: readonly PricingRateCard[],
  contract: PricingContract,
  period?: BillingPeriod,
): PricedWork {
  const groups = new Map<string, Group>();
  const heldOut: HeldOut[] = [];
  const seen = new Set<string>();

  for (const u of units) {
    validateUnit(u);
    if (seen.has(u.id)) throw new RangeError(`Work Unit ${u.id} is listed twice`);
    seen.add(u.id);
    const rateKey: RateKey = { role: u.role, band: u.band, unit: u.unit };
    if (contract.endDate !== null && u.workDate > contract.endDate) {
      heldOut.push({
        workUnitId: u.id,
        reason: "after_contract_end",
        workDate: u.workDate,
        rateKey,
      });
      continue;
    }
    // No normal and no overtime minutes: nothing to bill (slice 6.10). Held out, never dropped.
    if (u.unit !== "job" && u.quantityMinutes === 0 && u.otMinutes === 0) {
      heldOut.push({ workUnitId: u.id, reason: "no_minutes", workDate: u.workDate, rateKey });
      continue;
    }
    const card = rateCardInForce(rateCards, u.workDate, contract.endDate);
    const line = card ? findLine(card, rateKey) : null;
    if (!card || !line) {
      heldOut.push({ workUnitId: u.id, reason: "no_rate_line", workDate: u.workDate, rateKey });
      continue;
    }
    const lineIndex = card.lines.indexOf(line);
    const add = (overtime: boolean) => {
      const key = `${u.siteId}|${line.id}|${overtime ? "ot" : "normal"}`;
      let group = groups.get(key);
      if (!group) {
        group = {
          site: { id: u.siteId, name: u.siteName },
          card,
          line,
          lineIndex,
          overtime,
          units: [],
        };
        groups.set(key, group);
      }
      group.units.push(u);
    };
    // A shift or visit counts only when it has normal minutes (slice 6.1 money review): an
    // overtime-only day bills its overtime, never a whole shift.
    if (u.unit === "job" || u.quantityMinutes > 0) add(false);
    if (u.otMinutes > 0) {
      if (line.otRateKobo === null) {
        heldOut.push({ workUnitId: u.id, reason: "no_ot_rate", workDate: u.workDate, rateKey });
      } else {
        add(true);
      }
    }
  }

  const sorted = [...groups.values()].sort(
    (a, b) =>
      a.site.name.localeCompare(b.site.name, "en-GB") ||
      (a.site.id < b.site.id ? -1 : a.site.id > b.site.id ? 1 : 0) ||
      (a.card.effectiveFrom < b.card.effectiveFrom
        ? -1
        : a.card.effectiveFrom > b.card.effectiveFrom
          ? 1
          : 0) ||
      a.lineIndex - b.lineIndex ||
      Number(a.overtime) - Number(b.overtime),
  );
  const lines = sorted.map((g) => {
    // Sources in date order, then id, so a draft's canonical inputs don't depend on input order.
    g.units.sort((a, b) =>
      a.workDate === b.workDate ? (a.id < b.id ? -1 : 1) : a.workDate < b.workDate ? -1 : 1,
    );
    return buildWorkLine(g, period ?? spanOf(g.units));
  });
  return { lines, heldOut };
}

/** `priceWork(...).lines`: the name docs/PHASE_6.md gives the stage. */
export function priceWorkUnits(
  units: readonly PricingWorkUnit[],
  rateCards: readonly PricingRateCard[],
  contract: PricingContract,
  period?: BillingPeriod,
): PricedLine[] {
  return priceWork(units, rateCards, contract, period).lines;
}

// ---------------------------------------------------------------------------
// Fixed monthly
// ---------------------------------------------------------------------------

export interface UnpricedDays {
  from: string;
  to: string;
  reason: "no_rate_card" | "no_month_line" | "after_contract_end";
}

/**
 * A fixed-monthly contract's lines for `period` (already clamped to its go-live and end dates):
 * for each calendar month the period touches and each rate card version in force inside it, one
 * line per `month` rate line at rate × days ÷ days in the month, rounded once. Days with no
 * version in force come back unpriced.
 */
export function priceFixedMonthly(
  contract: PricingContract,
  rateCards: readonly PricingRateCard[],
  period: BillingPeriod,
): { lines: PricedLine[]; unpriced: UnpricedDays[] } {
  const lines: PricedLine[] = [];
  const unpriced: UnpricedDays[] = [];
  let effectiveTo = period.to;
  if (contract.endDate !== null && contract.endDate < period.to) {
    if (contract.endDate < period.from) {
      return { lines, unpriced: [{ ...period, reason: "after_contract_end" }] };
    }
    unpriced.push({ from: nextDay(contract.endDate), to: period.to, reason: "after_contract_end" });
    effectiveTo = contract.endDate;
  }

  for (const month of monthSlices({ from: period.from, to: effectiveTo })) {
    const dim = daysInMonth(month.from);
    // Walk the month's days, cutting a segment wherever the version in force changes.
    let segStart = month.from;
    let segCard = rateCardInForce(rateCards, month.from, contract.endDate);
    let day = month.from;
    const flush = (to: string) => {
      if (segCard === null) {
        unpriced.push({ from: segStart, to, reason: "no_rate_card" });
        return;
      }
      // A version in force with no month line bills nothing for these days: say so.
      if (!segCard.lines.some((line) => line.unit === "month")) {
        unpriced.push({ from: segStart, to, reason: "no_month_line" });
        return;
      }
      const days = daysInclusive(segStart, to);
      const segment = { from: segStart, to };
      segCard.lines.forEach((line) => {
        if (line.unit !== "month") return;
        // On cumulative days in the month, so pieces of one month add up to the monthly rate.
        const amount = prorateMonthSlice(
          line.rateKobo,
          Number(segStart.slice(8, 10)),
          Number(to.slice(8, 10)),
          dim,
        );
        lines.push({
          description: `${roleLabel(line)}, ${formatPeriod(segment)}`,
          sourceSummary: days === dim ? "1 month" : `${days} of ${dim} days`,
          rateLineId: line.id,
          rateCardId: segCard!.id,
          unit: "month",
          quantity: days === dim ? "1 month" : `${days} of ${dim} days`,
          unitRateKobo: line.rateKobo,
          amountKobo: amount,
          vatable: true,
          serviceType: line.serviceType,
          whtRateBps: line.whtRateBps,
          expectedWhtKobo: wht(amount, line.whtRateBps),
          sources: [{ kind: "fixed_period", contractId: contract.id, from: segStart, to }],
        });
      });
    };
    while (day <= month.to) {
      const card = rateCardInForce(rateCards, day, contract.endDate);
      if ((card?.id ?? null) !== (segCard?.id ?? null)) {
        flush(prevDay(day));
        segStart = day;
        segCard = card;
      }
      day = nextDay(day);
    }
    flush(month.to);
  }
  return { lines, unpriced: mergeUnpriced(unpriced) };
}

function mergeUnpriced(list: UnpricedDays[]): UnpricedDays[] {
  const sorted = [...list].sort((a, b) => (a.from < b.from ? -1 : 1));
  const out: UnpricedDays[] = [];
  for (const item of sorted) {
    const last = out.at(-1);
    if (last && last.reason === item.reason && nextDay(last.to) === item.from) last.to = item.to;
    else out.push({ ...item });
  }
  return out;
}

function nextDay(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function prevDay(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function daysInclusive(from: string, to: string): number {
  return (
    Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
  );
}

// ---------------------------------------------------------------------------
// Manual lines and disbursements
// ---------------------------------------------------------------------------

/**
 * The 4 agency conditions under which a cost passed on is a disbursement, outside VAT (the
 * accountant, 1 Dec 2026). All four must hold; otherwise VAT applies to the whole line.
 */
export interface DisbursementConditions {
  /** The third party's invoice is in the client's name. */
  clientNamedInvoice: boolean;
  /** The client was legally liable to pay it. */
  clientLiable: boolean;
  /** Passed on at cost, with no markup. */
  atCost: boolean;
  /** The company acted strictly as the client's agent, on its instructions. */
  onClientInstruction: boolean;
}

export const DISBURSEMENT_CONDITION_LABELS: Record<keyof DisbursementConditions, string> = {
  clientNamedInvoice: "The supplier's invoice is in the client's name",
  clientLiable: "The client was legally liable to pay it",
  atCost: "Passed on at cost, with no markup",
  onClientInstruction: "Paid as the client's agent, on its instructions",
};

export function meetsDisbursementConditions(c: DisbursementConditions | null | undefined): boolean {
  return Boolean(c && c.clientNamedInvoice && c.clientLiable && c.atCost && c.onClientInstruction);
}

export interface ManualLineInput {
  description: string;
  /** A whole number from 1. */
  quantity: number;
  /** Above zero. */
  unitRateKobo: Kobo;
  serviceType: ServiceType;
  /** Left out, the service type's default (reimbursed cost 0%, recruitment fee 5%, ...). */
  whtRateBps?: number;
  reason: string;
  /** Ticked when the person marks the line as a disbursement; null or left out for a charge. */
  disbursement?: DisbursementConditions | null;
}

/**
 * A manual line on a draft (a one-off charge, a reimbursable, a disbursement). A disbursement that
 * meets all 4 agency conditions carries no VAT and no WHT; one that doesn't is an ordinary line
 * with VAT on the whole of it.
 */
export function manualLine(input: ManualLineInput): PricedLine {
  if (!Number.isSafeInteger(input.quantity) || input.quantity < 1 || input.quantity > 1_000_000) {
    throw new RangeError("manualLine: quantity must be a whole number from 1 to 1,000,000");
  }
  if (input.unitRateKobo <= 0n) throw new RangeError("manualLine: the rate must be above zero");
  const disbursement = meetsDisbursementConditions(input.disbursement);
  const whtRateBps = disbursement ? 0 : (input.whtRateBps ?? DEFAULT_WHT_BPS[input.serviceType]);
  if (!Number.isSafeInteger(whtRateBps) || whtRateBps < 0 || whtRateBps > 2000) {
    throw new RangeError("manualLine: WHT must be 0 to 2000 basis points");
  }
  const amount = BigInt(input.quantity) * input.unitRateKobo;
  return {
    description: input.description.trim(),
    sourceSummary: disbursement ? "Disbursement at cost" : "Added by hand",
    rateLineId: null,
    rateCardId: null,
    unit: "manual",
    quantity: groupDigits(input.quantity),
    unitRateKobo: input.unitRateKobo,
    amountKobo: amount,
    vatable: !disbursement,
    serviceType: disbursement ? "reimbursed_cost" : input.serviceType,
    whtRateBps,
    expectedWhtKobo: wht(amount, whtRateBps),
    sources: [
      disbursement
        ? { kind: "manual", reason: input.reason.trim(), disbursement: true }
        : { kind: "manual", reason: input.reason.trim() },
    ],
  };
}

/** "₦12,500 × 22" for a line's rate column. */
export function formatLineRate(line: Pick<PricedLine, "unitRateKobo" | "quantity">): string {
  return `${line.quantity} × ${formatNaira(line.unitRateKobo)}`;
}
