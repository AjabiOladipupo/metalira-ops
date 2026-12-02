/**
 * Matching bank statement credits to invoices (slice 6.5; docs/PHASE_6.md decision 18 and
 * "Matching (6.5, pure)"). Pure: no database, no clock. The server gathers the open invoices and
 * the company's clients, scores every new credit line with `proposeCredits` and stores the
 * proposals; the SQL twin of the exact rule (`private.payment_exact_invoice`, migration
 * 20261127160000_payments_matching.sql) decides again before anything is confirmed without a
 * person.
 *
 * | level       | rule                                                                     |
 * | exact       | amount = outstanding of exactly one open invoice, and that invoice's     |
 * |             | number is the only invoice number in the narration: auto-confirmed       |
 * | high        | number in narration and amount = that invoice less expected WHT (or WHT  |
 * |             | and VAT, VAT-withholding clients); several numbers whose balances (or    |
 * |             | net-of-WHT amounts) sum to the amount; an exact amount and number that   |
 * |             | another open invoice shares or another waiting payment names             |
 * | medium      | number in narration, amount below (part payment) or above (overpayment,  |
 * |             | the rest kept as credit) the balance; several numbers that don't add up  |
 * | low         | no number; the payer's name matches one client and the amount equals an  |
 * |             | expected receipt of one of its open invoices                             |
 * | amount_only | no number, no name; the amount equals an expected receipt of one or more |
 * |             | open invoices (never pre-picks one of several)                           |
 * | none        | nothing above: Not matched                                               |
 *
 * Only `exact` is ever confirmed without a person (question 8's default: no auto-confirming
 * net-of-WHT payments). Narrations name payers and may hold account numbers: this module reads
 * them and never returns them; reasons carry invoice numbers, client names and amounts only.
 */

import { nameTokens } from "@/lib/bank-name-match";
import { formatNaira, type Kobo } from "@/lib/money";

import { findInvoiceNumbers, formatInvoiceNumber } from "./numbers";

/** The exact rule's version, stored on every payment the server confirms. */
export const MATCH_RULE_VERSION = "exact_v1";

export const MATCH_LEVELS = ["exact", "high", "medium", "low", "amount_only", "none"] as const;
export type MatchLevel = (typeof MATCH_LEVELS)[number];

export const MATCH_LEVEL_LABEL: Record<MatchLevel, string> = {
  exact: "Exact match",
  high: "Suggested match",
  medium: "Suggested match",
  low: "Suggested match",
  amount_only: "Amount matches",
  none: "Not matched",
};

export type ReceiptPattern = "full" | "less_wht" | "less_wht_and_vat";

/** A posted invoice with something still to pay, as the matcher sees it. */
export interface OpenInvoice {
  id: string;
  /** 412 for INV-0412. */
  numberValue: number;
  clientId: string;
  clientName: string;
  totalKobo: Kobo;
  outstandingKobo: Kobo;
  expectedWhtKobo: Kobo;
  expectedVatWithheldKobo: Kobo;
  /** Already recorded on allocations (net of reversals). */
  whtRecordedKobo: Kobo;
  vatWithheldKobo: Kobo;
  clientDeductsWht: "expected" | "not_deducted";
  clientWithholdsVat: boolean;
}

export interface MatchClient {
  id: string;
  name: string;
  legalName: string | null;
}

export interface CreditLine {
  id: string;
  amountKobo: Kobo;
  narration: string;
}

export interface ProposedAllocation {
  invoiceId: string;
  amountKobo: Kobo;
  whtKobo: Kobo;
  vatWithheldKobo: Kobo;
}

export interface MatchCandidate {
  invoiceId: string;
  numberValue: number;
  clientId: string;
  clientName: string;
  outstandingKobo: Kobo;
  /** The expected receipt the amount equals, if any. */
  pattern: ReceiptPattern | null;
}

export interface MatchProposal {
  level: MatchLevel;
  /** Plain English, no narration: "Part payment of INV-0413. ₦249,350.00 stays outstanding." */
  reason: string;
  candidates: MatchCandidate[];
  /** Filled in for one-click Accept; null when a person must choose. */
  allocations: ProposedAllocation[] | null;
  /** Kept as client credit on Accept (an overpayment). */
  creditKeptKobo: Kobo;
  /** The client the payment would belong to (the invoices', or a payer named in the narration). */
  clientId: string | null;
}

export interface ExpectedReceipt {
  pattern: ReceiptPattern;
  amountKobo: Kobo;
  whtKobo: Kobo;
  vatWithheldKobo: Kobo;
}

/**
 * What a client may pay now (decision 10): the balance; the balance less the expected WHT (a
 * client expected to deduct it, none recorded yet); and less the WHT and the VAT (a
 * VAT-withholding client, none withheld yet). Amounts above zero only.
 */
export function expectedReceipts(inv: OpenInvoice): ExpectedReceipt[] {
  const out: ExpectedReceipt[] = [];
  if (inv.outstandingKobo <= 0n) return out;
  out.push({ pattern: "full", amountKobo: inv.outstandingKobo, whtKobo: 0n, vatWithheldKobo: 0n });
  const wht =
    inv.clientDeductsWht === "expected" && inv.whtRecordedKobo === 0n ? inv.expectedWhtKobo : 0n;
  const vat =
    inv.clientWithholdsVat && inv.vatWithheldKobo === 0n ? inv.expectedVatWithheldKobo : 0n;
  if (wht > 0n && inv.outstandingKobo - wht > 0n) {
    out.push({
      pattern: "less_wht",
      amountKobo: inv.outstandingKobo - wht,
      whtKobo: wht,
      vatWithheldKobo: 0n,
    });
  }
  if (vat > 0n && inv.outstandingKobo - wht - vat > 0n) {
    out.push({
      pattern: "less_wht_and_vat",
      amountKobo: inv.outstandingKobo - wht - vat,
      whtKobo: wht,
      vatWithheldKobo: vat,
    });
  }
  return out;
}

const num = (inv: Pick<OpenInvoice, "numberValue">) => formatInvoiceNumber(inv.numberValue);

function listNumbers(values: readonly string[]): string {
  if (values.length <= 1) return values[0] ?? "";
  return `${values.slice(0, -1).join(", ")} and ${values[values.length - 1]}`;
}

function candidate(inv: OpenInvoice, pattern: ReceiptPattern | null): MatchCandidate {
  return {
    invoiceId: inv.id,
    numberValue: inv.numberValue,
    clientId: inv.clientId,
    clientName: inv.clientName,
    outstandingKobo: inv.outstandingKobo,
    pattern,
  };
}

function allocationOf(inv: OpenInvoice, r: ExpectedReceipt): ProposedAllocation {
  return {
    invoiceId: inv.id,
    amountKobo: r.amountKobo,
    whtKobo: r.whtKobo,
    vatWithheldKobo: r.vatWithheldKobo,
  };
}

function withheldText(r: ExpectedReceipt): string {
  return r.vatWithheldKobo > 0n
    ? `${formatNaira(r.whtKobo)} WHT and ${formatNaira(r.vatWithheldKobo)} VAT withheld`
    : `${formatNaira(r.whtKobo)} withholding tax`;
}

// Words that say nothing about who a company is.
const GENERIC = new Set([
  "LIMITED",
  "LTD",
  "NIGERIA",
  "NIG",
  "PLC",
  "COMPANY",
  "CO",
  "AND",
  "THE",
  "OF",
  "INTL",
  "INTERNATIONAL",
  "GROUP",
  "SERVICES",
  "ENTERPRISES",
  "VENTURES",
]);

function distinctive(name: string): string[] {
  return nameTokens(name).filter((t) => !GENERIC.has(t));
}

/** Whether every distinctive word of a client's name (or legal name) is in the narration. */
function payerNames(narrationTokens: ReadonlySet<string>, client: MatchClient): boolean {
  for (const name of [client.name, client.legalName]) {
    if (!name) continue;
    const words = distinctive(name);
    if (words.length === 0 || !words.some((w) => w.length >= 3)) continue;
    if (words.every((w) => narrationTokens.has(w))) return true;
  }
  return false;
}

/** Scores one credit against the open invoices (no other line considered). */
export function scoreCredit(
  line: CreditLine,
  invoices: readonly OpenInvoice[],
  clients: readonly MatchClient[],
): MatchProposal {
  const amount = line.amountKobo;
  const open = invoices.filter((i) => i.outstandingKobo > 0n);
  const numbers = findInvoiceNumbers(line.narration);
  const byNumber = new Map(open.map((i) => [i.numberValue, i]));
  const none = (reason: string, clientId: string | null = null): MatchProposal => ({
    level: "none",
    reason,
    candidates: [],
    allocations: null,
    creditKeptKobo: 0n,
    clientId,
  });

  if (numbers.length > 0) {
    const named = numbers.flatMap((n) => {
      const inv = byNumber.get(n);
      return inv ? [inv] : [];
    });
    // Numbers that aren't an open invoice are counted, never repeated: they were typed by the
    // payer and may be part of an account number (security review M2).
    const unknown = numbers.filter((n) => !byNumber.has(n)).length;
    const otherNumbers = (n: number) =>
      n === 1 ? "1 other invoice number" : `${n} other invoice numbers`;
    if (named.length === 0) {
      return none(
        `The narration names ${unknown === 1 ? "an invoice number" : `${unknown} invoice numbers`} with nothing outstanding. Allocate it or keep it as credit.`,
      );
    }
    const clientId = named.every((i) => i.clientId === named[0]!.clientId)
      ? named[0]!.clientId
      : null;
    const alsoUnknown =
      unknown > 0
        ? ` The narration also names ${otherNumbers(unknown)} with nothing outstanding.`
        : "";

    if (named.length === 1) {
      const inv = named[0]!;
      const receipts = expectedReceipts(inv);
      if (amount === inv.outstandingKobo) {
        const shared = open.filter((i) => i.id !== inv.id && i.outstandingKobo === amount);
        const allocations = [allocationOf(inv, receipts[0]!)];
        if (shared.length === 0 && numbers.length === 1) {
          return {
            level: "exact",
            reason: `Exact match: ${formatNaira(amount)} is the balance of ${num(inv)}, the only invoice number in the narration.`,
            candidates: [candidate(inv, "full")],
            allocations,
            creditKeptKobo: 0n,
            clientId: inv.clientId,
          };
        }
        return {
          level: "high",
          reason:
            shared.length > 0
              ? `Amount and number match ${num(inv)}, but ${listNumbers(shared.map(num))} ${shared.length === 1 ? "has" : "have"} the same balance. Check before accepting.`
              : `Pays ${num(inv)} in full.${alsoUnknown}`,
          candidates: [candidate(inv, "full")],
          allocations,
          creditKeptKobo: 0n,
          clientId: inv.clientId,
        };
      }
      const net = receipts.find((r) => r.pattern !== "full" && r.amountKobo === amount);
      if (net) {
        return {
          level: "high",
          reason: `Matches ${num(inv)} after ${withheldText(net)}.${alsoUnknown}`,
          candidates: [candidate(inv, net.pattern)],
          allocations: [allocationOf(inv, net)],
          creditKeptKobo: 0n,
          clientId: inv.clientId,
        };
      }
      if (amount < inv.outstandingKobo) {
        return {
          level: "medium",
          reason: `Part payment of ${num(inv)}. ${formatNaira(inv.outstandingKobo - amount)} stays outstanding.${alsoUnknown}`,
          candidates: [candidate(inv, null)],
          allocations: [
            { invoiceId: inv.id, amountKobo: amount, whtKobo: 0n, vatWithheldKobo: 0n },
          ],
          creditKeptKobo: 0n,
          clientId: inv.clientId,
        };
      }
      return {
        level: "medium",
        reason: `Pays ${num(inv)} in full; ${formatNaira(amount - inv.outstandingKobo)} over: kept as credit.${alsoUnknown}`,
        candidates: [candidate(inv, "full")],
        allocations: [allocationOf(inv, receipts[0]!)],
        creditKeptKobo: amount - inv.outstandingKobo,
        clientId: inv.clientId,
      };
    }

    // Several invoices in one transfer: their balances, or all net of WHT (and VAT), add up.
    // At most 5 invoices are filled in for Accept (the Change form's rows; money review L6).
    if (clientId !== null && named.length <= 5) {
      for (const pattern of ["full", "less_wht", "less_wht_and_vat"] as const) {
        const picks = named.map((inv) => {
          const receipts = expectedReceipts(inv);
          const pick =
            receipts.find((r) => r.pattern === pattern) ??
            (pattern === "less_wht_and_vat"
              ? receipts.find((r) => r.pattern === "less_wht")
              : undefined) ??
            receipts[0]!;
          return { inv, pick };
        });
        if (pattern !== "full" && picks.every((p) => p.pick.pattern === "full")) continue;
        const sum = picks.reduce((s, p) => s + p.pick.amountKobo, 0n);
        if (sum === amount) {
          return {
            level: "high",
            reason: `Pays ${listNumbers(named.map(num))} together${pattern === "full" ? "" : ", less the withholding tax"}.${alsoUnknown}`,
            candidates: picks.map((p) => candidate(p.inv, p.pick.pattern)),
            allocations: picks.map((p) => allocationOf(p.inv, p.pick)),
            creditKeptKobo: 0n,
            clientId,
          };
        }
      }
    }
    return {
      level: "medium",
      reason: `Names ${listNumbers(named.map(num))}, but the amount matches none of their balances. Choose how to split it.${alsoUnknown}`,
      candidates: named.map((inv) => candidate(inv, null)),
      allocations: null,
      creditKeptKobo: 0n,
      clientId,
    };
  }

  // No invoice number: the payer's name, then the amount alone.
  const tokens = new Set(nameTokens(line.narration));
  const payers = clients.filter((c) => payerNames(tokens, c));
  const matching = open.flatMap((inv) =>
    expectedReceipts(inv)
      .filter((r) => r.amountKobo === amount)
      .map((r) => ({ inv, r })),
  );
  if (payers.length === 1) {
    const payer = payers[0]!;
    const own = matching.filter((m) => m.inv.clientId === payer.id);
    if (own.length === 1) {
      const { inv, r } = own[0]!;
      return {
        level: "low",
        reason: `Amount and payer match ${num(inv)}${r.pattern === "full" ? "" : ` after ${withheldText(r)}`}; no invoice number in the narration.`,
        candidates: [candidate(inv, r.pattern)],
        allocations: [allocationOf(inv, r)],
        creditKeptKobo: 0n,
        clientId: inv.clientId,
      };
    }
    if (own.length > 1) {
      return {
        level: "low",
        reason: `The payer looks like ${payer.name}, and the amount matches ${listNumbers(own.map((m) => num(m.inv)))}. Choose one.`,
        candidates: own.map((m) => candidate(m.inv, m.r.pattern)),
        allocations: null,
        creditKeptKobo: 0n,
        clientId: payer.id,
      };
    }
    if (matching.length === 0) {
      return none(
        `The payer looks like ${payer.name}, but no open invoice of theirs has this amount. Allocate it or keep it as credit.`,
        payer.id,
      );
    }
  }
  if (matching.length === 1) {
    const { inv, r } = matching[0]!;
    return {
      level: "amount_only",
      reason: `The amount matches ${num(inv)} (${inv.clientName})${r.pattern === "full" ? "" : ` after ${withheldText(r)}`}; the narration names no invoice and no client.`,
      candidates: [candidate(inv, r.pattern)],
      allocations: [allocationOf(inv, r)],
      creditKeptKobo: 0n,
      clientId: inv.clientId,
    };
  }
  if (matching.length > 1) {
    return {
      level: "amount_only",
      reason: `The amount matches ${listNumbers(matching.map((m) => `${num(m.inv)} (${m.inv.clientName})`))}. Choose one.`,
      candidates: matching.map((m) => candidate(m.inv, m.r.pattern)),
      allocations: null,
      creditKeptKobo: 0n,
      clientId: null,
    };
  }
  return none("No open invoice has this amount, and the narration names no invoice.");
}

/**
 * Scores every waiting credit together. An exact match is demoted to `high` when another waiting
 * credit names the same invoice or proposes it (two payments for one invoice: a person decides),
 * as the SQL rule does.
 */
export function proposeCredits(
  lines: readonly CreditLine[],
  invoices: readonly OpenInvoice[],
  clients: readonly MatchClient[],
): Map<string, MatchProposal> {
  const out = new Map<string, MatchProposal>();
  for (const line of lines) out.set(line.id, scoreCredit(line, invoices, clients));
  const byNumber = new Map(invoices.map((i) => [i.numberValue, i.id]));
  const touches = new Map<string, Set<string>>();
  for (const line of lines) {
    const ids = new Set<string>();
    for (const n of findInvoiceNumbers(line.narration)) {
      const id = byNumber.get(n);
      if (id) ids.add(id);
    }
    for (const c of out.get(line.id)?.candidates ?? []) ids.add(c.invoiceId);
    touches.set(line.id, ids);
  }
  for (const line of lines) {
    const p = out.get(line.id)!;
    if (p.level !== "exact") continue;
    const invoiceId = p.candidates[0]!.invoiceId;
    const other = lines.some((l) => l.id !== line.id && touches.get(l.id)?.has(invoiceId));
    if (other) {
      out.set(line.id, {
        ...p,
        level: "high",
        reason: `Amount and number match ${formatInvoiceNumber(p.candidates[0]!.numberValue)}, but another payment waiting names it too. Check before accepting.`,
      });
    }
  }
  return out;
}
