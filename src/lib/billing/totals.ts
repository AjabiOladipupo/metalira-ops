/**
 * Invoice and credit-note totals (slice 6.0; docs/PHASE_6.md decisions 9, 10, 12 and 16,
 * docs/RULES_NIGERIA.md "Rounding" and "WHT and VAT withholding"). Pure.
 *
 * - Lines are already rounded once each (pricing.ts). The subtotal is their sum.
 * - VAT is worked out once per invoice: (Σ VAT-able line amounts) × the rate in force on the issue
 *   date, rounded half up. Only a `standard` treatment charges it; exempt, zero-rated, a company
 *   not VAT registered and a contract set not to charge VAT carry none (vat.ts).
 * - Expected WHT is the sum of the lines' own WHT (each rounded once, on the amount before VAT).
 *   A client that doesn't deduct WHT expects none.
 * - Expected receipts: the total; the total less WHT; the total less WHT and VAT (a client that
 *   withholds VAT). Bank matching (6.5) accepts these three patterns.
 * - Credit-note lines are negative and round half away from zero (`roundHalfUp` is symmetric), so
 *   a full credit note is exactly minus the invoice.
 */

import { addDays } from "@/lib/dates";
import { allocateKobo, applyBps, roundHalfUp, sumKobo, type Kobo } from "@/lib/money";

import type { PricedLine } from "./pricing";
import type { InvoiceVat, InvoiceVatTreatment } from "./vat";

export interface InvoiceTotals {
  subtotalKobo: Kobo;
  vatableKobo: Kobo;
  vatRateBps: number;
  vatKobo: Kobo;
  totalKobo: Kobo;
  expectedWhtKobo: Kobo;
  expectedVatWithheldKobo: Kobo;
  expectedReceipts: { pattern: "full" | "less_wht" | "less_wht_and_vat"; amountKobo: Kobo }[];
  /** Slice 6.0 addition (the accountant's answers): what the invoice does about VAT. */
  vatTreatment: InvoiceVatTreatment;
}

/** The client's tax settings (`clients.deducts_wht`, `clients.withholds_vat`, slice 2.4). */
export interface ClientTax {
  deductsWht: "expected" | "not_deducted";
  withholdsVat: boolean;
}

function checkVat(vat: InvoiceVat): void {
  if (!Number.isSafeInteger(vat.rateBps) || vat.rateBps < 0 || vat.rateBps > 2500) {
    throw new RangeError(`VAT rate ${vat.rateBps} bps is out of range`);
  }
}

function totalsFrom(
  lines: readonly PricedLine[],
  vat: InvoiceVat,
  client: ClientTax,
  vatOverride: Kobo | null,
): InvoiceTotals {
  checkVat(vat);
  const subtotalKobo = sumKobo(lines.map((l) => l.amountKobo));
  const charges = vat.treatment === "standard";
  const vatableKobo = charges
    ? sumKobo(lines.filter((l) => l.vatable).map((l) => l.amountKobo))
    : 0n;
  const vatRateBps = charges ? vat.rateBps : 0;
  // FP.5: VAT once on the gross VAT-able lines, plus each deposit deduction's own VAT share (zero
  // or negative). With no deduction this is the VAT once on the VAT-able lines, as always.
  const deductions = lines.filter((l) => l.unit === "deposit_deduction");
  const grossVatable =
    vatableKobo - sumKobo(deductions.filter((l) => l.vatable).map((l) => l.amountKobo));
  const vatKobo = charges
    ? (vatOverride ??
      (deductions.length === 0
        ? applyBps(vatableKobo, vatRateBps)
        : applyBps(grossVatable, vatRateBps) +
          sumKobo(
            deductions.map((l) => {
              const s = l.sources[0];
              return s?.kind === "deposit_deduction" ? s.vatKobo : 0n;
            }),
          )))
    : 0n;
  const totalKobo = subtotalKobo + vatKobo;
  const expectedWhtKobo =
    client.deductsWht === "expected" ? sumKobo(lines.map((l) => l.expectedWhtKobo)) : 0n;
  const expectedVatWithheldKobo = client.withholdsVat ? vatKobo : 0n;

  const expectedReceipts: InvoiceTotals["expectedReceipts"] = [
    { pattern: "full", amountKobo: totalKobo },
  ];
  if (expectedWhtKobo !== 0n) {
    expectedReceipts.push({ pattern: "less_wht", amountKobo: totalKobo - expectedWhtKobo });
  }
  if (expectedVatWithheldKobo !== 0n) {
    expectedReceipts.push({
      pattern: "less_wht_and_vat",
      amountKobo: totalKobo - expectedWhtKobo - expectedVatWithheldKobo,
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
    vatTreatment: vat.treatment,
  };
}

/**
 * An invoice's totals from its priced lines (every amount zero or above, except a final invoice's
 * deposit deductions, FP.5). With deductions, the subtotal, the VAT-able amount and the expected
 * WHT are what is left after them, and none may go below zero.
 */
export function invoiceTotals(
  lines: readonly PricedLine[],
  vat: InvoiceVat,
  client: ClientTax,
): InvoiceTotals {
  if (lines.some((l) => l.amountKobo < 0n && l.unit !== "deposit_deduction")) {
    throw new RangeError("invoiceTotals: an invoice line can't be negative; use a credit note");
  }
  if (lines.some((l) => l.unit === "deposit_deduction" && l.amountKobo >= 0n)) {
    throw new RangeError("invoiceTotals: a deposit deduction is negative");
  }
  const totals = totalsFrom(lines, vat, client, null);
  if (
    totals.subtotalKobo < 0n ||
    totals.vatableKobo < 0n ||
    totals.vatKobo < 0n ||
    sumKobo(lines.map((l) => l.expectedWhtKobo)) < 0n
  ) {
    throw new RangeError("invoiceTotals: the deposits deducted are more than the invoice");
  }
  return totals;
}

/** What earlier credit notes on the same invoice already reversed (positive kobo). */
export interface CreditedSoFar {
  vatKobo: Kobo;
  whtKobo: Kobo;
}

const NOTHING_CREDITED: CreditedSoFar = { vatKobo: 0n, whtKobo: 0n };

/**
 * A credit note's totals from its negative lines (`creditLine`), against the invoice it credits:
 * the VAT treatment and rate are the invoice's (never the rate in force on the credit note's
 * date). Pass `vatKobo` (zero or negative) when the VAT reversed is the credited lines' share of
 * the invoice's VAT (`vatShares`); otherwise it is worked out once on the credited amount, half
 * away from zero. Either way, with `creditedSoFar` from earlier credit notes, the VAT and the
 * expected WHT reversed are capped at what the invoice still has, so credit notes never reverse
 * more than the invoice charged. A credit note has no expected receipts (nothing is paid on it).
 */
export function creditNoteTotals(
  lines: readonly PricedLine[],
  invoice: Pick<InvoiceTotals, "vatTreatment" | "vatRateBps" | "vatKobo" | "expectedWhtKobo">,
  client: ClientTax,
  options: { vatKobo?: Kobo; creditedSoFar?: CreditedSoFar } = {},
): InvoiceTotals {
  if (lines.some((l) => l.amountKobo > 0n)) {
    throw new RangeError("creditNoteTotals: credit-note lines are negative");
  }
  if (options.vatKobo !== undefined && options.vatKobo > 0n) {
    throw new RangeError("creditNoteTotals: the VAT reversed is zero or negative");
  }
  const credited = options.creditedSoFar ?? NOTHING_CREDITED;
  const t = totalsFrom(
    lines,
    { treatment: invoice.vatTreatment, rateBps: invoice.vatRateBps },
    client,
    options.vatKobo ?? null,
  );
  const vatLeft = invoice.vatKobo - credited.vatKobo;
  const vatKobo = t.vatKobo < -vatLeft ? -vatLeft : t.vatKobo;
  const whtLeft = invoice.expectedWhtKobo - credited.whtKobo;
  const expectedWhtKobo = t.expectedWhtKobo < -whtLeft ? -whtLeft : t.expectedWhtKobo;
  return {
    ...t,
    vatKobo,
    totalKobo: t.subtotalKobo + vatKobo,
    expectedWhtKobo,
    expectedVatWithheldKobo: client.withholdsVat ? vatKobo : 0n,
    expectedReceipts: [],
  };
}

/**
 * A credit-note line that reverses `line`, in full (`amountKobo` left out) or by an amount (a
 * positive kobo figure up to what is left of the line). WHT on it rounds half away from zero,
 * mirroring the line it reverses; with `creditedSoFar` (earlier credits of this line) it is
 * capped at the WHT the line still has, and the credit that clears the line takes exactly the
 * rest.
 */
export function creditLine(
  line: PricedLine,
  amountKobo?: Kobo,
  creditedSoFar: { amountKobo: Kobo; whtKobo: Kobo } = { amountKobo: 0n, whtKobo: 0n },
): PricedLine {
  if (line.amountKobo < 0n)
    throw new RangeError("creditLine: credit an invoice line, not a credit");
  const left = line.amountKobo - creditedSoFar.amountKobo;
  const amount = amountKobo ?? left;
  if (amount <= 0n || amount > left) {
    throw new RangeError("creditLine: the amount credited is above zero and up to what is left");
  }
  const whtLeft = line.expectedWhtKobo - creditedSoFar.whtKobo;
  const worked = applyBps(-amount, line.whtRateBps);
  const wht = amount === left ? -whtLeft : worked < -whtLeft ? -whtLeft : worked;
  return {
    ...line,
    amountKobo: -amount,
    expectedWhtKobo: wht,
    sources: line.sources.map((s) => ({ ...s })),
  };
}

/**
 * Each line's share of the invoice's VAT, by `allocateKobo` on the VAT-able amounts, so the shares
 * always sum to the VAT exactly. Lines outside VAT get 0.
 */
export function vatShares(lines: readonly PricedLine[], vatKobo: Kobo): Kobo[] {
  const weights = lines.map((l) => (l.vatable && l.amountKobo > 0n ? l.amountKobo : 0n));
  if (weights.every((w) => w === 0n)) {
    if (vatKobo !== 0n) throw new RangeError("vatShares: VAT with no VAT-able line");
    return lines.map(() => 0n);
  }
  return allocateKobo(vatKobo, weights);
}

/** WHT on an amount before VAT at `bps`, rounded once (half away from zero). */
export function lineWht(amountKobo: Kobo, bps: number): Kobo {
  if (!Number.isSafeInteger(bps) || bps < 0 || bps > 2000) {
    throw new RangeError("lineWht: WHT must be 0 to 2000 basis points");
  }
  return roundHalfUp(amountKobo * BigInt(bps), 10_000n);
}

/**
 * Payment terms in days (decision 12): the contract's, else the client's, else the company's.
 * 0 is "Due on receipt".
 */
export function paymentTermsDays(terms: {
  contractDays: number | null;
  clientDays: number | null;
  organisationDays: number;
}): number {
  return terms.contractDays ?? terms.clientDays ?? terms.organisationDays;
}

/** Due date = issue date + terms. */
export function dueDate(issueDate: string, termsDays: number): string {
  if (!Number.isSafeInteger(termsDays) || termsDays < 0 || termsDays > 365) {
    throw new RangeError("dueDate: terms are 0 to 365 days");
  }
  return addDays(issueDate, termsDays);
}
