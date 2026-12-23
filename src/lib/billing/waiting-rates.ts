/**
 * Slice 13.7: work done before its rates were agreed. Pure: no database, no clock.
 *
 * A contract may go live with no rate card. Its days wait: held out of every draft, never ₦0. When
 * rates are agreed they are ordinary dated rate card versions, so the billing engine prices each day
 * at the version covering its own date. This module says what waits, and what agreed prices would
 * come to before anything is saved, with the same engine Ready to bill and the drafts use.
 */

import { addDays, formatDate } from "@/lib/dates";
import type { Kobo } from "@/lib/money";
import { normaliseKeyPart, STANDARD_BAND, type RateLine } from "@/lib/rate-cards";

import { daysBetweenInclusive, type BillingPeriod } from "./periods";
import {
  buildUnbilledQueue,
  type DraftPreview,
  type HeldOutGroup,
  type UnbilledInputs,
  type UnbilledRateCard,
} from "./unbilled";

/** The words every screen uses for a day with no agreed price. */
export const NO_RATE_YET = "No rate agreed yet";

/** Days waiting longer than this are marked as waiting too long. */
export const RATE_WAIT_LIMIT_DAYS = 30;

/** The kinds of contract that can start without rates: a job is recorded against its price. */
export const STARTS_WITHOUT_RATES = ["manned_post", "per_visit", "fixed_monthly"] as const;

/** Dated prices as a person enters them, oldest first. */
export interface AgreedVersion {
  effectiveFrom: string;
  lines: readonly RateLine[];
}

/** What waits for a price on one contract. */
export interface WaitingContract {
  contractId: string;
  clientId: string;
  clientName: string;
  reference: string;
  name: string;
  siteNames: string[];
  /** Charged by the month: `days` are calendar days, not worked ones. */
  monthly: boolean;
  /** Approved days (or calendar days, when monthly) with no price. */
  days: number;
  workedMinutes: number;
  overtimeMinutes: number;
  /** Days still waiting for approval. */
  pendingDays: number;
  oldest: string | null;
  /** Days since the oldest one. */
  ageDays: number;
}

/** `period` less `settled`, as whole pieces. */
export function lessRanges(
  period: BillingPeriod,
  settled: readonly BillingPeriod[],
): BillingPeriod[] {
  const parts: BillingPeriod[] = [];
  let from = period.from;
  for (const range of [...settled].sort((a, b) => (a.from < b.from ? -1 : 1))) {
    if (range.to < from || range.from > period.to) continue;
    if (range.from > from) parts.push({ from, to: addDays(range.from, -1) });
    from = addDays(range.to, 1);
  }
  if (from <= period.to) parts.push({ from, to: period.to });
  return parts;
}

/** Every contract with no rate card at all, with what waits on it up to `inputs.today`. */
export function waitingForRates(inputs: UnbilledInputs): WaitingContract[] {
  const priced = new Set(inputs.rateCards.map((c) => c.contractId));
  return inputs.contracts
    .filter((c) => !priced.has(c.id))
    .map((c) => {
      const monthly = c.type === "fixed_monthly";
      const last = c.endDate !== null && c.endDate < inputs.today ? c.endDate : inputs.today;
      const pieces =
        monthly && c.goLiveDate <= last
          ? lessRanges({ from: c.goLiveDate, to: last }, c.billedRanges)
          : [];
      const units = monthly ? [] : inputs.units.filter((u) => u.contractId === c.id);
      const oldest = monthly
        ? (pieces[0]?.from ?? null)
        : units.reduce<string | null>(
            (min, u) => (min === null || u.workDate < min ? u.workDate : min),
            null,
          );
      return {
        contractId: c.id,
        clientId: c.clientId,
        clientName: c.clientName,
        reference: c.reference,
        name: c.name,
        siteNames: c.sites.map((s) => s.name),
        monthly,
        days: monthly
          ? pieces.reduce((n, p) => n + daysBetweenInclusive(p.from, p.to), 0)
          : units.length,
        workedMinutes: units.reduce((n, u) => n + u.quantityMinutes, 0),
        overtimeMinutes: units.reduce((n, u) => n + u.otMinutes, 0),
        pendingDays: inputs.pending
          .filter((p) => p.contractId === c.id)
          .reduce((n, p) => n + p.days, 0),
        oldest,
        ageDays: oldest === null ? 0 : daysBetweenInclusive(oldest, inputs.today) - 1,
      };
    })
    .sort(
      (a, b) => b.ageDays - a.ageDays || a.clientName.localeCompare(b.clientName, "en"),
    );
}

/** The versions as rate cards: each runs to the day before the next, the last to the contract's end. */
export function agreedRateCards(
  contract: { id: string; endDate: string | null },
  versions: readonly AgreedVersion[],
): UnbilledRateCard[] {
  return versions.map((v, i) => {
    const next = versions[i + 1];
    return {
      id: `agreed-${i}`,
      contractId: contract.id,
      effectiveFrom: v.effectiveFrom,
      effectiveTo: next ? addDays(next.effectiveFrom, -1) : contract.endDate,
      lines: v.lines.map((l, j) => ({ ...l, id: `agreed-${i}-${j}` })),
    };
  });
}

export interface AgreedPreview {
  /** What each period's invoice would hold, exactly as Ready to bill would show it. */
  drafts: DraftPreview[];
  subtotalKobo: Kobo;
  vatKobo: Kobo;
  totalKobo: Kobo;
  /** Overtime with no overtime price: worked, and not billed. */
  overtimeNotBilled: HeldOutGroup[];
  /** Days before the first price, which would have none. */
  gap: BillingPeriod | null;
  /** Days waiting for approval, and what they would add (an estimate). */
  pendingDays: number;
  pendingKobo: Kobo;
}

/** What the agreed prices come to on one contract's worked days up to today. Nothing is saved. */
export function previewAgreedRates(
  inputs: UnbilledInputs,
  contractId: string,
  versions: readonly AgreedVersion[],
): AgreedPreview {
  const contract = inputs.contracts.find((c) => c.id === contractId);
  const first = versions[0];
  if (!contract || !first) {
    return {
      drafts: [],
      subtotalKobo: 0n,
      vatKobo: 0n,
      totalKobo: 0n,
      overtimeNotBilled: [],
      gap: null,
      pendingDays: 0,
      pendingKobo: 0n,
    };
  }
  const own: UnbilledInputs = {
    ...inputs,
    contracts: [contract],
    rateCards: agreedRateCards(contract, versions),
    units: inputs.units.filter((u) => u.contractId === contractId),
    pending: inputs.pending.filter((p) => p.contractId === contractId),
    // The work alone: rebilled costs and project stages have their own prices already.
    rebill: { costs: [], terms: [] },
    milestones: [],
  };
  const queue = buildUnbilledQueue(own, { upTo: inputs.today, billToToday: true });
  const entry = queue.clients[0]?.contracts[0];
  return {
    drafts: entry?.drafts ?? [],
    subtotalKobo: queue.subtotalKobo,
    vatKobo: queue.vatKobo,
    totalKobo: queue.totalKobo,
    overtimeNotBilled: entry?.overtimeNotBilled ?? [],
    gap:
      first.effectiveFrom > contract.goLiveDate
        ? { from: contract.goLiveDate, to: addDays(first.effectiveFrom, -1) }
        : null,
    pendingDays: queue.pending.days,
    pendingKobo: queue.pending.estimateKobo,
  };
}

/** One role and band the contract needs a price for, as its posts were set up. */
export interface PriceNeeded {
  role: string;
  band: string;
  unit: "shift" | "hour" | "visit";
}

/** The prices a contract's posts need, once each, in the order the posts were added. */
export function pricesNeeded(posts: readonly PriceNeeded[]): PriceNeeded[] {
  const seen = new Set<string>();
  return posts.flatMap((p) => {
    const band = normaliseKeyPart(p.band) || STANDARD_BAND;
    const key = `${normaliseKeyPart(p.role)}|${band}|${p.unit}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ role: p.role, band: p.band, unit: p.unit }];
  });
}

/** "12 days", "1 day". */
export function dayCount(n: number): string {
  return `${n.toLocaleString("en-NG")} ${n === 1 ? "day" : "days"}`;
}

/** "12 days since 1 Jan 2027, 2 more waiting for approval". */
export function waitingText(w: WaitingContract): string {
  const main =
    w.days === 0
      ? "No approved days yet"
      : `${dayCount(w.days)}${w.oldest ? ` since ${formatDate(w.oldest)}` : ""}`;
  return w.pendingDays > 0
    ? `${main}, ${w.days === 0 ? "" : "and "}${dayCount(w.pendingDays)} waiting for approval`
    : main;
}
