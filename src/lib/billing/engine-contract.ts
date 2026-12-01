/**
 * TEMPORARY ADAPTER for the billing engine (slice 6.0), built by slice 6.1 against the contract in
 * docs/PHASE_6.md "Calculation and matching design" while 6.0 is still being built. Pure: no
 * database, no clock. When 6.0 merges, `src/lib/billing/unbilled.ts` switches its imports to
 * 6.0's `periods.ts`, `pricing.ts`, `totals.ts` and `vat.ts` and this file is deleted; the types
 * below are the contract's own (`LineSource`, `PricedLine`, `InvoiceTotals`, `HeldOut`) so the
 * switch changes imports only. tests/unit/billing/engine-contract.test.ts pins the behaviour the
 * queue relies on (the golden INV-0412, INV-0413 and INV-0414 subtotals among it), so the real
 * engine has to pass the same checks.
 *
 * Money is `bigint` kobo throughout (CLAUDE.md rule 1). Rounding (RULES_NIGERIA "Rounding"):
 * once, half up, at the final value of each line; VAT once per invoice; WHT once per line.
 */

import { addDays } from "@/lib/dates";
import { applyBps, roundHalfUp, sumKobo, type Kobo } from "@/lib/money";
import {
  normaliseKeyPart,
  rateCardInForce,
  STANDARD_BAND,
  type RateUnit,
  type ServiceType,
} from "@/lib/rate-cards";

// ---------------------------------------------------------------------------
// The contract (docs/PHASE_6.md), verbatim
// ---------------------------------------------------------------------------

export type LineSource =
  | { kind: "work_unit"; workUnitId: string; minutes: number; otMinutes: number }
  | { kind: "fixed_period"; contractId: string; from: string; to: string }
  | { kind: "manual"; reason: string };

export interface PricedLine {
  description: string;
  sourceSummary: string;
  rateLineId: string | null;
  rateCardId: string | null;
  unit: "shift" | "hour" | "visit" | "month" | "job" | "overtime_hour" | "manual";
  quantity: string;
  unitRateKobo: bigint;
  amountKobo: bigint;
  vatable: boolean;
  serviceType: ServiceType;
  whtRateBps: number;
  expectedWhtKobo: bigint;
  sources: LineSource[];
}

export interface InvoiceTotals {
  subtotalKobo: bigint;
  vatableKobo: bigint;
  vatRateBps: number;
  vatKobo: bigint;
  totalKobo: bigint;
  expectedWhtKobo: bigint;
  expectedVatWithheldKobo: bigint;
  expectedReceipts: { pattern: "full" | "less_wht" | "less_wht_and_vat"; amountKobo: bigint }[];
}

export interface HeldOut {
  workUnitId: string;
  reason: "no_rate_line" | "no_ot_rate" | "after_contract_end";
}

// ---------------------------------------------------------------------------
// Inputs (what 6.1's unbilled read hands the engine)
// ---------------------------------------------------------------------------

export type ContractType = "manned_post" | "per_visit" | "fixed_monthly" | "per_job";
export type BillingFrequency = "monthly" | "fortnightly" | "weekly" | "on_completion";

export interface EngineContract {
  id: string;
  type: ContractType;
  billingFrequency: BillingFrequency;
  startDate: string;
  goLiveDate: string;
  endDate: string | null;
  vatApplies: boolean;
}

export interface EngineRateLine {
  id: string;
  role: string;
  band: string;
  unit: RateUnit;
  rateKobo: Kobo;
  otRateKobo: Kobo | null;
  serviceType: ServiceType;
  whtRateBps: number;
}

export interface EngineRateCard {
  id: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  lines: EngineRateLine[];
}

export interface EngineWorkUnit {
  id: string;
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

export interface BillingPeriod {
  from: string;
  to: string;
}

export interface ClientTax {
  deductsWht: "expected" | "not_deducted";
  withholdsVat: boolean;
}

/** VAT 7.5% from 1 Jan 2026 (RULES_NIGERIA "Invoicing"); 6.0's `vat_rates` replaces it. */
export const VAT_RATE_V1 = { rateBps: 750, effectiveFrom: "2026-01-01" } as const;

// ---------------------------------------------------------------------------
// Periods (6.0 periods.ts)
// ---------------------------------------------------------------------------

function daysInMonth(iso: string): number {
  const year = Number(iso.slice(0, 4));
  const month = Number(iso.slice(5, 7));
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function monthStart(iso: string): string {
  return `${iso.slice(0, 8)}01`;
}

function monthEnd(iso: string): string {
  return `${iso.slice(0, 8)}${String(daysInMonth(iso)).padStart(2, "0")}`;
}

/** 0 Monday … 6 Sunday. */
function weekday(iso: string): number {
  const day = new Date(`${iso}T00:00:00Z`).getUTCDay();
  return (day + 6) % 7;
}

/** Whole days from `a` to `b` (b − a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

const maxDate = (a: string, b: string) => (a > b ? a : b);
const minDate = (a: string, b: string) => (a < b ? a : b);

/**
 * The contract's billing periods that touch go-live to `upTo`, in arrears (decision 3), clamped to
 * the go-live and end dates: monthly the calendar month, weekly Monday to Sunday, fortnightly
 * 14-day periods from go-live, on_completion one period up to `upTo`. Only periods that have
 * ended by `upTo` are returned, unless `billToToday`, when the running period is cut at `upTo`.
 */
export function billingPeriods(
  contract: Pick<EngineContract, "billingFrequency" | "goLiveDate" | "endDate">,
  upTo: string,
  billToToday = false,
): BillingPeriod[] {
  const first = contract.goLiveDate;
  const last = contract.endDate === null ? upTo : minDate(contract.endDate, upTo);
  if (last < first) return [];
  if (contract.billingFrequency === "on_completion") return [{ from: first, to: last }];
  const periods: BillingPeriod[] = [];
  let start =
    contract.billingFrequency === "monthly"
      ? monthStart(first)
      : contract.billingFrequency === "weekly"
        ? addDays(first, -weekday(first))
        : first;
  for (let guard = 0; start <= last && guard < 2000; guard += 1) {
    const naturalEnd =
      contract.billingFrequency === "monthly"
        ? monthEnd(start)
        : addDays(start, contract.billingFrequency === "weekly" ? 6 : 13);
    const from = maxDate(start, first);
    const end = contract.endDate === null ? naturalEnd : minDate(naturalEnd, contract.endDate);
    if (end <= upTo) periods.push({ from, to: end });
    else if (billToToday) periods.push({ from, to: upTo });
    start = addDays(naturalEnd, 1);
  }
  return periods;
}

/** A month's fixed fee for part of the month: rate × days billed ÷ days in the month, half up. */
export function prorateMonth(rateKobo: Kobo, daysBilled: number, daysInTheMonth: number): Kobo {
  if (daysInTheMonth <= 0 || daysBilled < 0 || daysBilled > daysInTheMonth) {
    throw new RangeError("prorateMonth: days out of range");
  }
  if (daysBilled === daysInTheMonth) return rateKobo;
  return roundHalfUp(rateKobo * BigInt(daysBilled), BigInt(daysInTheMonth));
}

// ---------------------------------------------------------------------------
// Pricing (6.0 pricing.ts)
// ---------------------------------------------------------------------------

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "1–31 Oct 2026", "28 Sep – 4 Oct 2026", "28 Dec 2026 – 3 Jan 2027". */
export function formatRange(from: string, to: string): string {
  const [fy, fm, fd] = [from.slice(0, 4), Number(from.slice(5, 7)), Number(from.slice(8, 10))];
  const [ty, tm, td] = [to.slice(0, 4), Number(to.slice(5, 7)), Number(to.slice(8, 10))];
  const tail = `${td} ${MONTHS[tm - 1]} ${ty}`;
  if (from === to) return tail;
  if (fy !== ty) return `${fd} ${MONTHS[fm - 1]} ${fy} – ${tail}`;
  if (fm !== tm) return `${fd} ${MONTHS[fm - 1]} – ${tail}`;
  return `${fd}–${tail}`;
}

/** "Guard · Day", or "Guard" for the standard band. */
export function keyLabel(role: string, band: string): string {
  const b = band.trim();
  return normaliseKeyPart(b) === STANDARD_BAND || b === "" ? role.trim() : `${role.trim()} · ${b}`;
}

const UNIT_NOUN: Record<EngineWorkUnit["unit"], [string, string]> = {
  shift: ["shift", "shifts"],
  hour: ["hour", "hours"],
  visit: ["visit", "visits"],
  job: ["job", "jobs"],
};

function plural(n: number | bigint, [one, many]: [string, string]): string {
  return `${n.toLocaleString("en-NG")} ${n === 1 || n === 1n ? one : many}`;
}

/** 9,120 minutes as "152 h"; 90 as "1 h 30 min". */
export function formatMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h.toLocaleString("en-NG")} h` : `${h.toLocaleString("en-NG")} h ${m} min`;
}

function findLine(card: EngineRateCard | null, role: string, band: string, unit: RateUnit) {
  if (!card) return null;
  const r = normaliseKeyPart(role);
  const b = normaliseKeyPart(band) || STANDARD_BAND;
  return (
    card.lines.find(
      (l) =>
        l.unit === unit &&
        normaliseKeyPart(l.role) === r &&
        (normaliseKeyPart(l.band) || STANDARD_BAND) === b,
    ) ?? null
  );
}

export interface PricingResult {
  lines: PricedLine[];
  heldOut: HeldOut[];
}

interface Group {
  siteId: string;
  line: EngineRateLine;
  card: EngineRateCard;
  overtime: boolean;
  units: EngineWorkUnit[];
}

/**
 * Prices Work Units for one contract and period: each unit at the rate card version in force on
 * its date (nothing after the contract's end), its key joined to a rate line by
 * `normaliseKeyPart`; grouped by (site, rate line, normal or overtime) so every line has one rate
 * and one WHT rate. A unit with no line is held out (`no_rate_line`, `after_contract_end`); a
 * unit with overtime on a line with no overtime rate bills its normal part only and is flagged
 * (`no_ot_rate`).
 */
export function priceWorkUnits(
  units: readonly EngineWorkUnit[],
  rateCards: readonly EngineRateCard[],
  contract: Pick<EngineContract, "endDate">,
  period: BillingPeriod,
  siteName: (siteId: string) => string,
): PricingResult {
  const groups = new Map<string, Group>();
  const heldOut: HeldOut[] = [];
  const add = (key: string, make: () => Group, unit: EngineWorkUnit) => {
    const group = groups.get(key) ?? make();
    group.units.push(unit);
    groups.set(key, group);
  };
  for (const unit of units) {
    if (contract.endDate !== null && unit.workDate > contract.endDate) {
      heldOut.push({ workUnitId: unit.id, reason: "after_contract_end" });
      continue;
    }
    const card = rateCardInForce(rateCards, unit.workDate, contract.endDate);
    const line = findLine(card, unit.role, unit.band, unit.unit);
    if (!card || !line) {
      heldOut.push({ workUnitId: unit.id, reason: "no_rate_line" });
      continue;
    }
    const billsNormal = unit.kind === "job" || unit.quantityMinutes > 0;
    if (billsNormal) {
      add(
        `${unit.siteId}|${line.id}|n`,
        () => ({ siteId: unit.siteId, line, card, overtime: false, units: [] }),
        unit,
      );
    }
    if (unit.kind !== "job" && unit.otMinutes > 0) {
      if (line.otRateKobo === null) {
        heldOut.push({ workUnitId: unit.id, reason: "no_ot_rate" });
      } else {
        add(
          `${unit.siteId}|${line.id}|o`,
          () => ({ siteId: unit.siteId, line, card, overtime: true, units: [] }),
          unit,
        );
      }
    }
  }

  const lines: PricedLine[] = [...groups.values()].map((g) => {
    const label = keyLabel(g.line.role, g.line.band);
    // The rate card version's overlap with the period, so a rate change inside the period gives
    // two lines with their own dates.
    const range = formatRange(
      maxDate(period.from, g.card.effectiveFrom),
      g.card.effectiveTo === null ? period.to : minDate(period.to, g.card.effectiveTo),
    );
    const site = siteName(g.siteId);
    const sources: LineSource[] = g.units.map((u) => ({
      kind: "work_unit",
      workUnitId: u.id,
      minutes: u.quantityMinutes,
      otMinutes: u.otMinutes,
    }));
    let unit: PricedLine["unit"];
    let quantity: string;
    let rate: Kobo;
    let amount: Kobo;
    let summary: string;
    let noun: string;
    if (g.overtime) {
      const minutes = g.units.reduce((s, u) => s + u.otMinutes, 0);
      rate = g.line.otRateKobo ?? 0n;
      amount = roundHalfUp(BigInt(minutes) * rate, 60n);
      unit = "overtime_hour";
      quantity = formatMinutes(minutes);
      summary = `${formatMinutes(minutes)} overtime on ${plural(g.units.length, ["day", "days"])}`;
      noun = "overtime";
    } else if (g.line.unit === "hour") {
      const minutes = g.units.reduce((s, u) => s + u.quantityMinutes, 0);
      rate = g.line.rateKobo;
      amount = roundHalfUp(BigInt(minutes) * rate, 60n);
      unit = "hour";
      quantity = formatMinutes(minutes);
      summary = `${formatMinutes(minutes)} on ${plural(g.units.length, ["approved day", "approved days"])}`;
      noun = "hours";
    } else if (g.line.unit === "job") {
      const count = g.units.reduce((s, u) => s + (u.quantity ?? 0), 0);
      rate = g.line.rateKobo;
      amount = BigInt(count) * rate;
      unit = "job";
      quantity = count.toLocaleString("en-NG");
      summary = plural(g.units.length, ["recorded job", "recorded jobs"]);
      noun = "jobs";
    } else {
      const count = g.units.length;
      const kind = g.line.unit === "visit" ? "visit" : "shift";
      rate = g.line.rateKobo;
      amount = BigInt(count) * rate;
      unit = kind;
      quantity = count.toLocaleString("en-NG");
      summary = plural(
        count,
        kind === "visit"
          ? ["approved visit", "approved visits"]
          : ["approved shift", "approved shifts"],
      );
      noun = UNIT_NOUN[kind][1];
    }
    return {
      description: `${label} ${noun}, ${range} · ${site}`,
      sourceSummary: summary,
      rateLineId: g.line.id,
      rateCardId: g.card.id,
      unit,
      quantity,
      unitRateKobo: rate,
      amountKobo: amount,
      vatable: true,
      serviceType: g.line.serviceType,
      whtRateBps: g.line.whtRateBps,
      expectedWhtKobo: applyBps(amount, g.line.whtRateBps),
      sources,
    };
  });
  // By site, rate key and kind, then by date, so a rate change reads in order.
  const sortKey = (l: PricedLine) => {
    const card = rateCards.find((c) => c.id === l.rateCardId);
    const from = card ? maxDate(period.from, card.effectiveFrom) : period.from;
    return `${l.description.replace(/, [^·]*·/, " ·")}|${from}`;
  };
  lines.sort((a, b) => {
    const ka = sortKey(a);
    const kb = sortKey(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  return { lines, heldOut };
}

export interface FixedPricing {
  lines: PricedLine[];
  /** Days of the period with no monthly rate line on the version in force. */
  gaps: BillingPeriod[];
}

/**
 * The part of a month's fee for days `fromDay` to `toDay` (1-based) of an N-day month, rounded on
 * running totals so any split of a month sums to the monthly rate exactly:
 * round(rate × toDay ÷ N) − round(rate × (fromDay − 1) ÷ N), half up.
 */
export function monthSlice(rateKobo: Kobo, fromDay: number, toDay: number, inMonth: number): Kobo {
  if (fromDay < 1 || toDay < fromDay || toDay > inMonth) {
    throw new RangeError("monthSlice: days out of range");
  }
  const n = BigInt(inMonth);
  return roundHalfUp(rateKobo * BigInt(toDay), n) - roundHalfUp(rateKobo * BigInt(fromDay - 1), n);
}

/**
 * A fixed-monthly contract's lines for one period (decision 4): each `month` rate line once per
 * calendar month at its rate, prorated by calendar days from go-live and to the end date
 * (`monthSlice`, so weekly or early bills of a month add up to its rate), split where the rate
 * card version changes inside the month. Days in `billedRanges` (already on a standing invoice
 * line) are skipped.
 */
export function priceFixedPeriod(
  contract: Pick<EngineContract, "id" | "goLiveDate" | "endDate">,
  rateCards: readonly EngineRateCard[],
  period: BillingPeriod,
  siteLabel: string,
  billedRanges: readonly BillingPeriod[] = [],
): FixedPricing {
  const lines: PricedLine[] = [];
  const gaps: BillingPeriod[] = [];
  const from = maxDate(period.from, contract.goLiveDate);
  const to = contract.endDate === null ? period.to : minDate(period.to, contract.endDate);
  let day = from;
  while (day <= to) {
    const billed = billedRanges.find((r) => r.from <= day && day <= r.to);
    if (billed) {
      day = addDays(billed.to, 1);
      continue;
    }
    const nextBilled = billedRanges
      .map((r) => r.from)
      .filter((f) => f > day)
      .sort()[0];
    const card = rateCardInForce(rateCards, day, contract.endDate);
    const segEndByMonth = minDate(
      minDate(monthEnd(day), to),
      nextBilled ? addDays(nextBilled, -1) : to,
    );
    const segEnd =
      card && card.effectiveTo !== null ? minDate(segEndByMonth, card.effectiveTo) : segEndByMonth;
    let end = segEnd;
    if (!card) {
      // The gap runs until the next version starts (or the segment ends).
      const next = rateCards
        .map((c) => c.effectiveFrom)
        .filter((f) => f > day)
        .sort()[0];
      end = next ? minDate(addDays(next, -1), segEndByMonth) : segEndByMonth;
    }
    const monthLines = card ? card.lines.filter((l) => l.unit === "month") : [];
    if (monthLines.length === 0) {
      gaps.push({ from: day, to: end });
    }
    const days = daysBetween(day, end) + 1;
    const inMonth = daysInMonth(day);
    const firstDay = Number(day.slice(8, 10));
    for (const line of monthLines) {
      const amount = monthSlice(line.rateKobo, firstDay, firstDay + days - 1, inMonth);
      lines.push({
        description: `${keyLabel(line.role, line.band)}, ${formatRange(day, end)} · ${siteLabel}`,
        sourceSummary: days === inMonth ? "Full month" : `${days} of ${inMonth} days`,
        rateLineId: line.id,
        rateCardId: card!.id,
        unit: "month",
        quantity: days === inMonth ? "1" : `${days} of ${inMonth} days`,
        unitRateKobo: line.rateKobo,
        amountKobo: amount,
        vatable: true,
        serviceType: line.serviceType,
        whtRateBps: line.whtRateBps,
        expectedWhtKobo: applyBps(amount, line.whtRateBps),
        sources: [{ kind: "fixed_period", contractId: contract.id, from: day, to: end }],
      });
    }
    day = addDays(end, 1);
  }
  return { lines, gaps };
}

// ---------------------------------------------------------------------------
// Totals (6.0 totals.ts)
// ---------------------------------------------------------------------------

/**
 * Subtotal, VAT once on the VAT-able lines (when the contract charges VAT), total, expected WHT
 * (the lines' own, summed; none when the client doesn't deduct), VAT withheld (the VAT, for a
 * client that withholds it) and the expected receipts (decision 10).
 */
export function invoiceTotals(
  lines: readonly PricedLine[],
  vat: { applies: boolean; rateBps: number },
  client: ClientTax,
): InvoiceTotals {
  const subtotalKobo = sumKobo(lines.map((l) => l.amountKobo));
  const vatableKobo = vat.applies
    ? sumKobo(lines.filter((l) => l.vatable).map((l) => l.amountKobo))
    : 0n;
  const vatRateBps = vat.applies ? vat.rateBps : 0;
  const vatKobo = vat.applies ? applyBps(vatableKobo, vat.rateBps) : 0n;
  const totalKobo = subtotalKobo + vatKobo;
  const expectedWhtKobo =
    client.deductsWht === "expected" ? sumKobo(lines.map((l) => l.expectedWhtKobo)) : 0n;
  const expectedVatWithheldKobo = client.withholdsVat ? vatKobo : 0n;
  const expectedReceipts: InvoiceTotals["expectedReceipts"] = [
    { pattern: "full", amountKobo: totalKobo },
  ];
  if (expectedWhtKobo > 0n) {
    expectedReceipts.push({ pattern: "less_wht", amountKobo: totalKobo - expectedWhtKobo });
  }
  if (client.withholdsVat && vatKobo > 0n) {
    expectedReceipts.push({
      pattern: "less_wht_and_vat",
      amountKobo: totalKobo - expectedWhtKobo - vatKobo,
    });
  }
  return {
    subtotalKobo,
    vatableKobo,
    vatRateBps,
    vatKobo,
    totalKobo,
    expectedWhtKobo,
    expectedVatWithheldKobo,
    expectedReceipts,
  };
}
