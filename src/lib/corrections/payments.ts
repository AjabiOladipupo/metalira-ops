import { formatNaira, type Kobo } from "@/lib/money";

import type { CorrectionExplainer } from "./explainer";

/**
 * Slice 11.13: the three lines above "Reverse" on a payment's allocation on Money in. Pure. The
 * amounts are the allocation row's own (what `private.reverse_allocation` copies back as
 * negatives) and the invoice's balance as the page already shows it.
 */

const naira = (k: Kobo) => formatNaira(k);

export interface ReverseAllocationFacts {
  /** The invoice's number. */
  invoiceNumber: string;
  /** The payment's own amount (positive). */
  paymentKobo: Kobo;
  /** This allocation: what it settled, the WHT and the VAT withheld recorded with it. */
  amountKobo: Kobo;
  whtKobo: Kobo;
  vatWithheldKobo: Kobo;
  /** The invoice's state now, when the page has it. */
  invoice: { paidInFull: boolean; outstandingKobo: Kobo } | null;
}

export function reverseAllocationExplainer(f: ReverseAllocationFacts): CorrectionExplainer {
  const extras = [
    f.whtKobo > 0n ? `${naira(f.whtKobo)} WHT` : null,
    f.vatWithheldKobo > 0n ? `${naira(f.vatWithheldKobo)} VAT withheld` : null,
  ].filter((x): x is string => x !== null);
  const state = f.invoice
    ? f.invoice.paidInFull
      ? ` ${f.invoiceNumber} is paid in full.`
      : ` ${f.invoiceNumber} still has ${naira(f.invoice.outstandingKobo)} due.`
    : "";
  const withExtras = extras.length > 0 ? ` (with ${extras.join(" and ")})` : "";
  return {
    happened: `${naira(f.amountKobo)}${withExtras} of this ${naira(f.paymentKobo)} payment was allocated to ${f.invoiceNumber}.${state}`,
    changes: [
      `Reversing puts ${naira(f.amountKobo)} back on the payment to allocate again, and takes that allocation${extras.length > 0 ? `, with its ${extras.join(" and ")},` : ""} off what ${f.invoiceNumber} has been paid. ${f.invoiceNumber} owes that much more again.`,
      "The payment, its bank statement line and the allocation itself stay on record, the allocation marked Reversed. A receipt issued for the payment is withdrawn, and if the payment still pays other invoices a new receipt replaces it.",
    ],
    next: "Write why, choose Preview the reversal, then Reverse it. Then allocate the freed money to the right invoice.",
  };
}
