/**
 * Deposits and the final invoice (Freelancer pack FP.5; docs/FREELANCER_PACK.md section d,
 * docs/RULES_NIGERIA.md "Accountant's answers (4 Dec 2026)" answers 4 to 8). Pure: no database,
 * no clock. The SQL twins are private.deposit_facts and private.deposit_deduction_figures
 * (migration 20261206030000_deposits.sql), which work the same figures out under a lock; the
 * database refuses a draft whose figures differ.
 *
 * - A deposit invoice is an ordinary posted invoice (its own INV- number) of kind `deposit` with
 *   one line, "Advance Deposit for <service>" (answer 8). Its VAT is charged at its own tax point
 *   (answer 7: an advance payment is a tax point), once on the line, as on every invoice; its
 *   expected WHT is on the deposit's amount before VAT (answer 5).
 * - The final invoice prices the work as usual (the gross contract sum) and deducts each deposit
 *   with a line "Less: deposit, INV-0123" of minus the deposit's amount before VAT (answers 4 and
 *   5). Its WHT is minus the deposit line's WHT for that amount, and its VAT share is minus the
 *   deposit's VAT for that amount; a deduction that uses the rest of a deposit takes exactly the
 *   VAT and WHT the deposit has left, so a deposit and its final invoice together charge exactly
 *   the gross sum's VAT and WHT, to the kobo.
 * - VAT on a final invoice is therefore (VAT on the gross lines, once, half up) + (the deductions'
 *   VAT shares). That is the VAT on the remaining balance (answer 4) to within a kobo of rounding;
 *   the kobo always goes where the two invoices together match the gross sum (Claude default under
 *   the owner's delegation, 4 Dec 2026; docs/FREELANCER_PACK.md "What FP.5 built").
 * - A deposit is deducted only on a final invoice with the deposit's own VAT treatment and rate
 *   (otherwise the VAT already charged and the VAT on the balance are at different rates: a
 *   question for the accountant, refused until answered).
 */

import { formatDate } from "@/lib/dates";
import { applyBps, roundHalfUp, sumKobo, type Kobo } from "@/lib/money";
import type { ServiceType } from "@/lib/rate-cards";

import type { PricedLine } from "./pricing";
import type { InvoiceVatTreatment } from "./vat";

/** The most a deposit line takes (the database's invoice line bound). */
export const MAX_DEPOSIT_KOBO = 100_000_000_000_000n;

/** Up to 100%, in basis points. */
export const MAX_DEPOSIT_PERCENT_BPS = 10_000;

export class DepositError extends Error {
  override name = "DepositError";
}

/** The service a deposit is for, as printed after "Advance Deposit for". */
export function depositDescription(service: string): string {
  return `Advance Deposit for ${service.replace(/\s+/g, " ").trim()}`;
}

/** The deduction line's text on a final invoice. */
export function deductionDescription(depositNumber: string): string {
  return `Less: deposit, ${depositNumber}`;
}

/**
 * The deposit's amount before VAT: a fixed amount, or a percentage of a sum (rounded half up
 * once, as every line).
 */
export function depositAmount(
  spec:
    { kind: "amount"; amountKobo: Kobo } | { kind: "percent"; baseKobo: Kobo; percentBps: number },
): Kobo {
  if (spec.kind === "amount") {
    if (spec.amountKobo <= 0n || spec.amountKobo > MAX_DEPOSIT_KOBO) {
      throw new DepositError("A deposit is above zero.");
    }
    return spec.amountKobo;
  }
  if (
    !Number.isSafeInteger(spec.percentBps) ||
    spec.percentBps < 1 ||
    spec.percentBps > MAX_DEPOSIT_PERCENT_BPS
  ) {
    throw new DepositError("A deposit is 0.01% to 100% of the sum.");
  }
  if (spec.baseKobo <= 0n || spec.baseKobo > MAX_DEPOSIT_KOBO) {
    throw new DepositError("The sum is above zero.");
  }
  const amount = applyBps(spec.baseKobo, spec.percentBps);
  if (amount <= 0n) throw new DepositError("That deposit rounds to nothing.");
  return amount;
}

/** The one line of a deposit invoice. */
export function depositLine(input: {
  service: string;
  amountKobo: Kobo;
  serviceType: ServiceType;
  whtRateBps: number;
}): PricedLine {
  if (input.amountKobo <= 0n || input.amountKobo > MAX_DEPOSIT_KOBO) {
    throw new DepositError("A deposit is above zero.");
  }
  if (!Number.isSafeInteger(input.whtRateBps) || input.whtRateBps < 0 || input.whtRateBps > 2000) {
    throw new DepositError("WHT is 0% to 20%.");
  }
  return {
    description: depositDescription(input.service),
    sourceSummary: "Advance deposit",
    rateLineId: null,
    rateCardId: null,
    unit: "deposit",
    quantity: "1",
    unitRateKobo: input.amountKobo,
    amountKobo: input.amountKobo,
    vatable: true,
    serviceType: input.serviceType,
    whtRateBps: input.whtRateBps,
    expectedWhtKobo: applyBps(input.amountKobo, input.whtRateBps),
    sources: [{ kind: "deposit", service: input.service.replace(/\s+/g, " ").trim() }],
  };
}

/** A posted deposit invoice as a final invoice sees it (private.deposit_facts). */
export interface DepositFacts {
  invoiceId: string;
  number: string;
  contractId: string;
  issueDate: string;
  service: string;
  /** The deposit line's amount before VAT, its WHT rate and WHT, and the invoice's VAT. */
  amountKobo: Kobo;
  whtRateBps: number;
  whtKobo: Kobo;
  vatKobo: Kobo;
  serviceType: ServiceType;
  vatTreatment: InvoiceVatTreatment;
  vatRateBps: number;
  /**
   * What is left to deduct, after credit notes on the deposit and the deductions on other
   * standing invoices (drafts and posted, not credited): amount, VAT and WHT, each zero or above.
   */
  availableKobo: Kobo;
  vatLeftKobo: Kobo;
  whtLeftKobo: Kobo;
  /** The client's tax settings on the deposit invoice (a final invoice must have the same). */
  clientDeductsWht: "expected" | "not_deducted";
  clientWithholdsVat: boolean;
  /**
   * Money review M2: the part of the deposit before VAT the client has settled (in proportion to
   * what is allocated to it, rounded down; all of it once nothing is outstanding), and what of
   * that is left to deduct (paid, not credited, not yet deducted). Only that is deducted: Claude
   * default under the owner's delegation, 5 Dec 2026 (review M2).
   */
  paidKobo: Kobo;
  deductibleKobo: Kobo;
}

/** The VAT share and WHT a deduction of `amountKobo` takes (both zero or negative). */
export function deductionFigures(
  deposit: Pick<
    DepositFacts,
    | "availableKobo"
    | "vatLeftKobo"
    | "whtLeftKobo"
    | "vatRateBps"
    | "whtRateBps"
    | "deductibleKobo"
    | "number"
  >,
  amountKobo: Kobo,
): { vatKobo: Kobo; whtKobo: Kobo } {
  if (amountKobo <= 0n || amountKobo > deposit.availableKobo) {
    throw new DepositError("That is more than is left of the deposit.");
  }
  if (amountKobo > deposit.deductibleKobo) {
    throw new DepositError(unpaidMessage(deposit.number));
  }
  if (amountKobo === deposit.availableKobo) {
    return { vatKobo: -deposit.vatLeftKobo, whtKobo: -deposit.whtLeftKobo };
  }
  const vat = applyBps(amountKobo, deposit.vatRateBps);
  const wht = applyBps(amountKobo, deposit.whtRateBps);
  return {
    vatKobo: -(vat < deposit.vatLeftKobo ? vat : deposit.vatLeftKobo),
    whtKobo: -(wht < deposit.whtLeftKobo ? wht : deposit.whtLeftKobo),
  };
}

/** A deduction to put on a final invoice draft (stored as its line). */
export interface DeductionRecord {
  depositInvoiceId: string;
  /** Positive: the part of the deposit's amount before VAT deducted. */
  amountKobo: Kobo;
}

/** The deduction line for `amountKobo` of `deposit`, at the final invoice's VAT. */
export function deductionLine(deposit: DepositFacts, amountKobo: Kobo): PricedLine {
  const { vatKobo, whtKobo } = deductionFigures(deposit, amountKobo);
  return {
    description: deductionDescription(deposit.number),
    sourceSummary: `Deposit invoiced ${formatDate(deposit.issueDate)}`,
    rateLineId: null,
    rateCardId: null,
    unit: "deposit_deduction",
    quantity: "1",
    unitRateKobo: -amountKobo,
    amountKobo: -amountKobo,
    vatable: true,
    serviceType: deposit.serviceType,
    whtRateBps: deposit.whtRateBps,
    expectedWhtKobo: whtKobo,
    sources: [
      {
        kind: "deposit_deduction",
        depositInvoiceId: deposit.invoiceId,
        depositNumber: deposit.number,
        vatKobo,
      },
    ],
  };
}

/** The refusal (MLDP7 in the database) for more of a deposit than the client has paid. */
export function unpaidMessage(depositNumber: string): string {
  return `Only what the client has paid of deposit ${depositNumber} is deducted. Record its payment in Collections first, or deduct less.`;
}

/** Why a deposit can't be deducted on a final invoice; null when it can. */
export function deductionRefusal(
  deposit: DepositFacts,
  invoice: {
    contractId: string;
    vatTreatment: InvoiceVatTreatment;
    vatRateBps: number;
    clientDeductsWht: "expected" | "not_deducted";
    clientWithholdsVat: boolean;
  },
): string | null {
  if (deposit.contractId !== invoice.contractId) {
    return "A deposit is deducted only on its own contract's invoices.";
  }
  if (deposit.availableKobo <= 0n) return `Nothing is left of ${deposit.number} to deduct.`;
  if (deposit.deductibleKobo <= 0n) return unpaidMessage(deposit.number);
  // Review L3: the same VAT and the same client tax settings, as the database compares.
  if (
    deposit.vatTreatment !== invoice.vatTreatment ||
    deposit.vatRateBps !== invoice.vatRateBps ||
    deposit.clientDeductsWht !== invoice.clientDeductsWht ||
    deposit.clientWithholdsVat !== invoice.clientWithholdsVat
  ) {
    return `${deposit.number} was invoiced with different VAT or client tax settings. Ask your accountant how to deduct it; the app doesn't yet.`;
  }
  return null;
}

/** The deduction line's VAT share (zero or negative), from its source. */
export function deductionVat(line: PricedLine): Kobo {
  const source = line.sources[0];
  if (line.unit !== "deposit_deduction" || source?.kind !== "deposit_deduction") return 0n;
  return source.vatKobo;
}

export function isDeduction(line: Pick<PricedLine, "unit">): boolean {
  return line.unit === "deposit_deduction";
}

/**
 * The amount before VAT whose total with VAT is `grossKobo` (a deposit received by transfer,
 * answer 7): the largest amount whose total is at most the money received. When no amount makes
 * the total exactly, the kobo left over stay with the payment (as the client's credit).
 */
export function preVatFromGross(grossKobo: Kobo, vatRateBps: number): Kobo {
  if (grossKobo <= 0n) throw new DepositError("The amount received is above zero.");
  if (!Number.isSafeInteger(vatRateBps) || vatRateBps < 0 || vatRateBps > 2500) {
    throw new DepositError("VAT is 0% to 25%.");
  }
  const total = (a: Kobo) => a + applyBps(a, vatRateBps);
  let amount = roundHalfUp(grossKobo * 10_000n, 10_000n + BigInt(vatRateBps));
  while (amount > 0n && total(amount) > grossKobo) amount -= 1n;
  while (total(amount + 1n) <= grossKobo) amount += 1n;
  if (amount <= 0n) throw new DepositError("That amount is too small for a deposit.");
  return amount;
}

/**
 * What a final invoice prints about its deposits (answer 4): the gross contract sum (the lines
 * before deductions), each deposit already invoiced with its VAT, and the net balance subject to
 * new VAT. Null when the invoice deducts no deposit.
 */
export interface FinalInvoiceSummary {
  grossKobo: Kobo;
  deposits: { number: string; amountKobo: Kobo; vatKobo: Kobo }[];
  depositsKobo: Kobo;
  depositsVatKobo: Kobo;
  balanceKobo: Kobo;
}

export function finalInvoiceSummary(
  lines: readonly Pick<PricedLine, "unit" | "amountKobo" | "sources">[],
): FinalInvoiceSummary | null {
  const deductions = lines.filter((l) => l.unit === "deposit_deduction");
  if (deductions.length === 0) return null;
  const grossKobo = sumKobo(
    lines.filter((l) => l.unit !== "deposit_deduction").map((l) => l.amountKobo),
  );
  const deposits = deductions.map((l) => {
    const s = l.sources[0];
    return {
      number: s?.kind === "deposit_deduction" ? s.depositNumber : "deposit",
      amountKobo: -l.amountKobo,
      vatKobo: s?.kind === "deposit_deduction" ? -s.vatKobo : 0n,
    };
  });
  const depositsKobo = sumKobo(deposits.map((d) => d.amountKobo));
  return {
    grossKobo,
    deposits,
    depositsKobo,
    depositsVatKobo: sumKobo(deposits.map((d) => d.vatKobo)),
    balanceKobo: grossKobo - depositsKobo,
  };
}

/**
 * The deposit before VAT that a client's transfer of `receivedKobo` pays (answer 7): the largest
 * amount whose expected receipt (`receiptOf`, never decreasing as the amount grows: the invoice's
 * total less what the client is expected to withhold) is at most the money received. `exact` says
 * whether that receipt equals the money received; when it doesn't, the kobo left over stay with
 * the payment as the client's credit.
 */
export function depositFromReceived(
  receivedKobo: Kobo,
  receiptOf: (amountKobo: Kobo) => Kobo,
): { amountKobo: Kobo; exact: boolean } {
  if (receivedKobo <= 0n) throw new DepositError("The amount received is above zero.");
  // A receipt is at least 0.8 × the amount (WHT is at most 20%), so the answer is below 2 × it.
  let lo = 0n;
  let hi = receivedKobo * 2n + 1n;
  while (hi - lo > 1n) {
    const mid = (lo + hi) / 2n;
    if (receiptOf(mid) <= receivedKobo) lo = mid;
    else hi = mid;
  }
  if (lo <= 0n) throw new DepositError("That amount is too small for a deposit.");
  if (lo > MAX_DEPOSIT_KOBO) throw new DepositError("That deposit is too large.");
  return { amountKobo: lo, exact: receiptOf(lo) === receivedKobo };
}
