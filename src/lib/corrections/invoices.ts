import { formatNaira, type Kobo } from "@/lib/money";

import type { CorrectionExplainer } from "./explainer";

/**
 * Slice 11.13: the three lines above "Credit this invoice". Pure. The figures are the invoice's
 * own balance (`invoice_balances`, as the invoice page shows it) and what is left to credit on
 * each line (`lineLeft`, the credit note form's own "left to credit"). The exact credit note
 * total, VAT and WHT are the server's preview, shown before the note is posted.
 */

const naira = (k: Kobo) => formatNaira(k);
const lines = (n: number) => `${n} ${n === 1 ? "line" : "lines"}`;

export interface CreditNoteFacts {
  number: string;
  clientName: string;
  /** The invoice's balance, or null when it can't be read (the figures are then left out). */
  balance: {
    totalKobo: Kobo;
    /** Cash and applied client credit. */
    paidKobo: Kobo;
    /** Credit notes already posted against it (positive). */
    creditedKobo: Kobo;
    outstandingKobo: Kobo;
  } | null;
  /**
   * The lines with something left to credit: how many, and the sum left before VAT. The sum is
   * null for a deposit invoice, where only the part no final invoice deducts can be credited and
   * the line sums would overstate it.
   */
  openLineCount: number;
  leftKobo: Kobo | null;
  /** At least one of them has Work Units or days that "Bill its work again" can free. */
  canBillAgain: boolean;
}

export function creditNoteExplainer(f: CreditNoteFacts): CorrectionExplainer {
  const b = f.balance;
  const happened = b
    ? `${f.number} is posted for ${naira(b.totalKobo)}. ${f.clientName} has paid ${naira(b.paidKobo)} and still owes ${naira(b.outstandingKobo)}${b.creditedKobo > 0n ? `; earlier credit notes took ${naira(b.creditedKobo)} off it` : ""}.`
    : `${f.number} is posted, so it can't be edited. Mistakes on it are corrected with a credit note.`;
  const changes = [
    `A credit note leaves ${f.number} unchanged and takes what you credit off what ${f.clientName} owes.${f.leftKobo === null ? "" : ` Up to ${naira(f.leftKobo)} before VAT is left to credit, on ${lines(f.openLineCount)}.`}`,
  ];
  if (b) {
    changes.push(
      b.outstandingKobo > 0n
        ? `What you credit lowers the ${naira(b.outstandingKobo)} still owed. Any part beyond that goes to ${f.clientName}'s credit, to apply or refund, and WHT it already deducted is kept.`
        : `${f.clientName} owes nothing on it now, so what you credit goes to its credit, to apply or refund, and WHT it already deducted is kept.`,
    );
  }
  if (f.canBillAgain) {
    changes.push("A line you tick Bill its work again goes back to the unbilled queue.");
  }
  return {
    happened,
    changes,
    next: "Choose the whole invoice or some lines, add a reason, then Preview credit note. The preview shows the exact total before you post.",
  };
}
