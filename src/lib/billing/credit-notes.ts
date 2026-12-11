/**
 * Credit notes (slice 6.7; docs/PHASE_6.md decision 16, RULES_NIGERIA "Accountant's answers":
 * credit notes before and after payment). Pure. The SQL twin is `private.post_credit_note`
 * (migration 20261127190000_credit_notes.sql), which works the figures out itself; this module
 * gives the screen's preview the same figures, and the database refuses a credit note whose total
 * differs from the one the person saw.
 *
 * - Each credited line goes through 6.0's `creditLine` (WHT half away from zero, capped at what the
 *   line still has; a credit that clears the line takes exactly the rest).
 * - The totals go through 6.0's `creditNoteTotals` at the invoice's own VAT treatment and rate
 *   (never the rate on the credit note's date), capped at what earlier credit notes left. A credit
 *   note that leaves nothing on any line takes exactly the VAT left, so credit notes always sum to
 *   minus the invoice.
 * - "Bill again" is allowed only on a line with Work Units or days (not a manual line), credited
 *   in full.
 * - `creditRelease`: before payment a credit note just lowers what the invoice owes (its expected
 *   WHT falls with it). Whatever it takes beyond what the invoice still owes is released: the WHT
 *   the client already deducted on the credited lines is kept (the company keeps the WHT credit,
 *   the accountant), the VAT it already withheld on them too, and the rest (net cash plus the VAT
 *   adjustment) becomes the client's credit, to apply or refund. Recorded WHT is attributed first
 *   to what the invoice still stands for, so over- and under-deductions come out right.
 */

import type { Kobo } from "@/lib/money";

import type { PricedLine } from "./pricing";
import { creditLine, creditNoteTotals } from "./totals";
import type { InvoiceVatTreatment } from "./vat";

export type CreditableLineKind =
  | "work"
  | "overtime"
  | "fixed"
  | "job"
  | "manual"
  | "deposit"
  | "deposit_deduction"
  | "cost"
  | "milestone";

/** A posted invoice line and what earlier credit notes took off it (positive kobo). */
export interface CreditableLine {
  id: string;
  position: number;
  kind: CreditableLineKind;
  description: string;
  amountKobo: Kobo;
  expectedWhtKobo: Kobo;
  whtRateBps: number;
  vatable: boolean;
  creditedKobo: Kobo;
  creditedWhtKobo: Kobo;
}

export interface CreditableInvoice {
  vatTreatment: InvoiceVatTreatment;
  vatRateBps: number;
  vatKobo: Kobo;
  expectedWhtKobo: Kobo;
  clientDeductsWht: "expected" | "not_deducted";
  clientWithholdsVat: boolean;
  /** VAT and expected WHT earlier credit notes reversed (positive kobo). */
  creditedVatKobo: Kobo;
  creditedWhtKobo: Kobo;
  lines: readonly CreditableLine[];
  /**
   * FP.5, a deposit invoice: what of the deposit no final invoice deducts (positive kobo). Only
   * that is credited; a deducted part is credited on the final invoice. Left out otherwise.
   */
  depositAvailableKobo?: Kobo;
  /**
   * FP.5 (money review M1), a deposit invoice: the deposit's VAT and WHT that no final invoice
   * deducts and no credit note took (positive kobo). A credit of the rest of the deposit takes
   * exactly these; a part is capped at them. Left out otherwise.
   */
  depositVatLeftKobo?: Kobo;
  depositWhtLeftKobo?: Kobo;
}

export interface CreditPick {
  lineId: string;
  /** Positive kobo up to what is left on the line; left out for all of it. */
  amountKobo?: Kobo;
  billAgain: boolean;
}

export interface ComposedCreditLine {
  lineId: string;
  position: number;
  description: string;
  /** Negative. */
  amountKobo: Kobo;
  /** Zero or negative. */
  whtKobo: Kobo;
  vatable: boolean;
  billAgain: boolean;
  /** This credit leaves nothing on the line. */
  clearsLine: boolean;
}

export interface ComposedCreditNote {
  lines: ComposedCreditLine[];
  subtotalKobo: Kobo;
  vatableKobo: Kobo;
  vatKobo: Kobo;
  totalKobo: Kobo;
  expectedWhtKobo: Kobo;
  expectedVatWithheldKobo: Kobo;
  /** After this credit note, nothing is left on any line. */
  clearsInvoice: boolean;
}

export class CreditNoteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CreditNoteError";
  }
}

/** What is left to credit on a line (positive kobo). */
export function lineLeft(line: CreditableLine): Kobo {
  return line.amountKobo - line.creditedKobo;
}

function asPriced(line: CreditableLine): PricedLine {
  return {
    description: line.description,
    sourceSummary: "",
    rateLineId: null,
    rateCardId: null,
    unit: "manual",
    quantity: "1",
    unitRateKobo: line.amountKobo,
    amountKobo: line.amountKobo,
    vatable: line.vatable,
    serviceType: "services",
    whtRateBps: line.whtRateBps,
    expectedWhtKobo: line.expectedWhtKobo,
    sources: [],
  };
}

/** The credit note's lines and totals for these picks, in the invoice's line order. */
export function composeCreditNote(
  invoice: CreditableInvoice,
  picks: readonly CreditPick[],
): ComposedCreditNote {
  if (picks.length === 0) throw new CreditNoteError("Choose at least one line to credit.");
  const byId = new Map(invoice.lines.map((l) => [l.id, l]));
  const seen = new Set<string>();
  const chosen = picks.map((p) => {
    const line = byId.get(p.lineId);
    if (!line) throw new CreditNoteError("A line isn't on this invoice.");
    if (seen.has(p.lineId)) throw new CreditNoteError("Choose each line once.");
    seen.add(p.lineId);
    return { pick: p, line };
  });
  chosen.sort((a, b) => a.line.position - b.line.position);

  const lines: ComposedCreditLine[] = [];
  const priced: PricedLine[] = [];
  const takenNow = new Map<string, Kobo>();
  const deductionsNow: ComposedCreditLine[] = [];
  let depositCredit: Kobo | undefined;
  for (const { pick, line } of chosen) {
    const left = lineLeft(line);
    // FP.5: a final invoice's deposit deduction (negative) is credited back only in full, and
    // only by a credit note that clears the whole invoice (checked below): then the deposit is
    // free for the invoice that replaces this one.
    if (line.kind === "deposit_deduction") {
      if (pick.amountKobo !== undefined || pick.billAgain || left >= 0n) {
        throw new CreditNoteError(
          "A deposit deduction is credited only in full, with the rest of the invoice.",
        );
      }
      const credit: ComposedCreditLine = {
        lineId: line.id,
        position: line.position,
        description: line.description,
        amountKobo: -left,
        whtKobo: -(line.expectedWhtKobo - line.creditedWhtKobo),
        vatable: line.vatable,
        billAgain: false,
        clearsLine: true,
      };
      takenNow.set(line.id, left);
      deductionsNow.push(credit);
      lines.push(credit);
      continue;
    }
    if (
      line.kind === "deposit" &&
      invoice.depositAvailableKobo !== undefined &&
      (pick.amountKobo ?? left) > invoice.depositAvailableKobo
    ) {
      throw new CreditNoteError(
        "A final invoice deducts part of this deposit: credit at most what is left of it, or credit the final invoice first.",
      );
    }
    const amount = pick.amountKobo ?? left;
    if (amount <= 0n || amount > left) {
      throw new CreditNoteError(`That is more than is left to credit on line ${line.position}.`);
    }
    if (pick.billAgain && (amount !== left || line.kind === "manual")) {
      throw new CreditNoteError(
        "Only a line with Work Units or days, credited in full, can be billed again.",
      );
    }
    let credited = creditLine(asPriced(line), amount, {
      amountKobo: line.creditedKobo,
      whtKobo: line.creditedWhtKobo,
    });
    // FP.5 (money review M1): a deposit's credit is measured against what no final invoice
    // deducts: the rest takes exactly the WHT left, a part is capped at it (the VAT below).
    if (
      line.kind === "deposit" &&
      invoice.depositAvailableKobo !== undefined &&
      invoice.depositWhtLeftKobo !== undefined
    ) {
      depositCredit = amount;
      const whtLeft = invoice.depositWhtLeftKobo;
      const wht =
        amount === invoice.depositAvailableKobo
          ? -whtLeft
          : credited.expectedWhtKobo < -whtLeft
            ? -whtLeft
            : credited.expectedWhtKobo;
      credited = { ...credited, expectedWhtKobo: wht };
    }
    priced.push(credited);
    takenNow.set(line.id, amount);
    lines.push({
      lineId: line.id,
      position: line.position,
      description: line.description,
      amountKobo: credited.amountKobo,
      whtKobo: credited.expectedWhtKobo,
      vatable: line.vatable,
      // Slice 7.4: a rebilled cost credited in full always goes back to the unbilled queue (as
      // the database's post_credit_note); a part credit keeps it billed. Slice 8.5: so does a
      // project milestone.
      billAgain:
        line.kind === "cost" || line.kind === "milestone" ? amount === left : pick.billAgain,
      clearsLine: amount === left,
    });
  }

  const clearsInvoice = invoice.lines.every((l) => lineLeft(l) - (takenNow.get(l.id) ?? 0n) === 0n);
  const vatLeft = invoice.vatKobo - invoice.creditedVatKobo;
  // FP.5: what the invoice's lines still stand for never goes below zero (a final invoice's work
  // lines can't be credited past its deposit deductions), and a deduction is credited only with
  // the rest of the invoice.
  const subtotalAfter = invoice.lines.reduce(
    (s, l) => s + lineLeft(l) - (takenNow.get(l.id) ?? 0n),
    0n,
  );
  if (subtotalAfter < 0n) {
    throw new CreditNoteError(
      "That credits more than this invoice charges after its deposit. Credit the whole invoice instead.",
    );
  }
  if (deductionsNow.length > 0) {
    if (!clearsInvoice) {
      throw new CreditNoteError(
        "A deposit deduction is credited only in full, with the rest of the invoice.",
      );
    }
    const subtotalKobo = lines.reduce((s, l) => s + l.amountKobo, 0n);
    // Money review M3: a final invoice a 100% deposit brings to nothing still reverses, with a
    // note of nothing that gives its deductions back (this branch always clears the invoice).
    if (subtotalKobo > 0n) {
      throw new CreditNoteError("This invoice has nothing left to credit.");
    }
    const vatableKobo =
      invoice.vatTreatment === "standard"
        ? lines.filter((l) => l.vatable).reduce((s, l) => s + l.amountKobo, 0n)
        : 0n;
    const vatKobo = invoice.vatTreatment === "standard" ? -vatLeft : 0n;
    const whtLeft = invoice.expectedWhtKobo - invoice.creditedWhtKobo;
    const lineWht = lines.reduce((s, l) => s + l.whtKobo, 0n);
    const expectedWhtKobo =
      invoice.clientDeductsWht === "expected" ? (lineWht < -whtLeft ? -whtLeft : lineWht) : 0n;
    return {
      lines,
      subtotalKobo,
      vatableKobo,
      vatKobo,
      totalKobo: subtotalKobo + vatKobo,
      expectedWhtKobo,
      expectedVatWithheldKobo: invoice.clientWithholdsVat ? vatKobo : 0n,
      clearsInvoice,
    };
  }
  const totals = creditNoteTotals(
    priced,
    {
      vatTreatment: invoice.vatTreatment,
      vatRateBps: invoice.vatRateBps,
      vatKobo: invoice.vatKobo,
      expectedWhtKobo: invoice.expectedWhtKobo,
    },
    { deductsWht: invoice.clientDeductsWht, withholdsVat: invoice.clientWithholdsVat },
    {
      ...(clearsInvoice && invoice.vatTreatment === "standard" ? { vatKobo: -vatLeft } : {}),
      creditedSoFar: { vatKobo: invoice.creditedVatKobo, whtKobo: invoice.creditedWhtKobo },
    },
  );
  // FP.5 (money review M1): a deposit's VAT, as its WHT above.
  let vatKobo = totals.vatKobo;
  if (
    depositCredit !== undefined &&
    invoice.vatTreatment === "standard" &&
    invoice.depositVatLeftKobo !== undefined
  ) {
    const vatLeftOfDeposit = invoice.depositVatLeftKobo;
    vatKobo =
      depositCredit === invoice.depositAvailableKobo
        ? -vatLeftOfDeposit
        : vatKobo < -vatLeftOfDeposit
          ? -vatLeftOfDeposit
          : vatKobo;
  }
  return {
    lines,
    subtotalKobo: totals.subtotalKobo,
    vatableKobo: totals.vatableKobo,
    vatKobo,
    totalKobo: totals.subtotalKobo + vatKobo,
    expectedWhtKobo: totals.expectedWhtKobo,
    expectedVatWithheldKobo: invoice.clientWithholdsVat ? vatKobo : totals.expectedVatWithheldKobo,
    clearsInvoice,
  };
}

export interface ReleaseInput {
  /** The credit note's total, as a positive figure. */
  creditKobo: Kobo;
  /** What the invoice still owes just before. */
  outstandingKobo: Kobo;
  /**
   * The WHT and VAT withheld still expected on what the invoice stands for after this credit note
   * (0 for a client that doesn't deduct or withhold). Recorded WHT belongs to that first.
   */
  whtLeftExpectedKobo: Kobo;
  vatLeftExpectedKobo: Kobo;
  /** WHT and VAT withheld recorded on the invoice's allocations, and what earlier credit notes kept. */
  whtRecordedKobo: Kobo;
  whtKeptSoFarKobo: Kobo;
  vatWithheldKobo: Kobo;
  vatKeptSoFarKobo: Kobo;
}

export interface Release {
  /** What the credit note takes beyond what the invoice still owed. */
  releasedKobo: Kobo;
  /** WHT the client deducted beyond what the rest of the invoice expects: the company keeps it. */
  whtKeptKobo: Kobo;
  /** VAT withheld beyond what the rest of the invoice expects: never paid to the company in cash. */
  vatKeptKobo: Kobo;
  /** Net cash plus the VAT adjustment: the client's credit. */
  toCreditKobo: Kobo;
}

const min = (...v: Kobo[]): Kobo => v.reduce((a, b) => (b < a ? b : a));
const max0 = (v: Kobo): Kobo => (v < 0n ? 0n : v);

/** How a credit note's part beyond what the invoice owes is released (the SQL's twin). */
export function creditRelease(r: ReleaseInput): Release {
  const releasedKobo = max0(r.creditKobo - r.outstandingKobo);
  if (releasedKobo === 0n) {
    return { releasedKobo, whtKeptKobo: 0n, vatKeptKobo: 0n, toCreditKobo: 0n };
  }
  // Recorded WHT (and VAT withheld) covers the part of the invoice still standing first; only
  // the rest is kept here, so no cash credit is ever given for WHT the client didn't pay in cash.
  const whtKeptKobo = max0(
    min(releasedKobo, r.whtRecordedKobo - r.whtKeptSoFarKobo - max0(r.whtLeftExpectedKobo)),
  );
  const vatKeptKobo = max0(
    min(
      releasedKobo - whtKeptKobo,
      r.vatWithheldKobo - r.vatKeptSoFarKobo - max0(r.vatLeftExpectedKobo),
    ),
  );
  return {
    releasedKobo,
    whtKeptKobo,
    vatKeptKobo,
    toCreditKobo: releasedKobo - whtKeptKobo - vatKeptKobo,
  };
}

/** "CN-0001.pdf". */
export function creditNoteFileName(number: string): string {
  return `${number.replace(/[^A-Z0-9-]/gi, "")}.pdf`;
}

/**
 * The WHT credit-note tracker's state for one allocation with WHT (the accountant's words; AC.1
 * money review M1 and M2: "short" while the note's share is below the WHT recorded, and
 * "waiting_on_note" while the invoice's whole-invoice note still has a share to spread).
 */
export type WhtNoteState = "awaited" | "short" | "received" | "waiting_on_note";

export function whtNoteLabel(state: WhtNoteState): string {
  if (state === "received") return "WHT credit note received";
  if (state === "short") return "WHT credit note short";
  if (state === "waiting_on_note") return "Waiting on the invoice's credit note";
  return "Awaiting WHT credit note";
}

/**
 * The WHT a client would be expected to deduct on one allocation (a part payment): the invoice's
 * expected WHT in proportion to what the allocation settled (cash, WHT and VAT withheld) of the
 * invoice's total, rounded half up once. Shown beside what the client actually deducted, so a part
 * payment's WHT difference is visible before the invoice is settled. Null when nothing is expected.
 */
export function allocationExpectedWht(a: {
  settledKobo: Kobo;
  /** What the invoice stands for: its total less credit notes, plus what they released. */
  invoiceTotalKobo: Kobo;
  expectedWhtKobo: Kobo;
}): Kobo | null {
  if (a.expectedWhtKobo <= 0n || a.invoiceTotalKobo <= 0n || a.settledKobo <= 0n) return null;
  const n = a.expectedWhtKobo * a.settledKobo;
  const q = n / a.invoiceTotalKobo;
  return (n % a.invoiceTotalKobo) * 2n >= a.invoiceTotalKobo ? q + 1n : q;
}

/**
 * A credit note line's text (FP.5, review L6): the invoice line's description, except that a
 * final invoice's deposit deduction given back reads "Deposit deduction reversed, INV-0123" (its
 * amount is positive: the deposit is owed against again).
 */
export function creditNoteLineDescription(
  line: { description?: string; kind?: string } | null,
): string {
  const description = line?.description ?? "Invoice line";
  if (line?.kind !== "deposit_deduction") return description;
  const number = /^Less: deposit, (.+)$/.exec(description)?.[1];
  return number
    ? `Deposit deduction reversed, ${number}`
    : `Deposit deduction reversed: ${description}`;
}
