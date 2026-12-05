import type { Kobo } from "@/lib/money";

import type { Ageing } from "./ageing";

/**
 * The money parts of a client's health card (docs/LIRA.md L2.10, decision 13). Pure and tested:
 * the overdue figures are the ageing engine's own per-client totals (`ageingBuckets`), passed
 * through; the credit-note total is the sum of the notes' own whole-kobo totals (₦0 notes left
 * out).
 */

export interface ClientOverdue {
  overdueInvoices: number;
  overdueKobo: string;
  outstandingInvoices: number;
  outstandingKobo: string;
  /** Days past due of the client's oldest overdue invoice; 0 when nothing is overdue. */
  oldestDaysOverdue: number;
}

export function clientOverdue(ageing: Ageing, clientId: string): ClientOverdue {
  const own = ageing.byClient.get(clientId);
  const oldest = ageing.invoices
    .filter((i) => i.clientId === clientId && i.daysPastDue > 0)
    .reduce((max, i) => Math.max(max, i.daysPastDue), 0);
  return {
    overdueInvoices: own?.overdue.count ?? 0,
    overdueKobo: (own?.overdue.kobo ?? 0n).toString(),
    outstandingInvoices: own?.outstanding.count ?? 0,
    outstandingKobo: (own?.outstanding.kobo ?? 0n).toString(),
    oldestDaysOverdue: oldest,
  };
}

export interface ClientCreditNotes {
  since: string;
  creditNotes: number;
  /** The notes' totals together, as a positive figure (credit notes are stored negative). */
  creditedKobo: string;
  /** Up to 5 numbers, newest first. */
  numbers: string[];
}

export function clientCreditNotes(
  notes: readonly { number: string; issueDate: string; totalKobo: Kobo }[],
  since: string,
): ClientCreditNotes {
  // A ₦0 note (FP.5's reversal of a final invoice brought to ₦0) credits nothing: it is left out
  // of the count, the total and the numbers (L2.20 money review L1).
  const recent = notes
    .filter((n) => n.issueDate >= since && n.totalKobo !== 0n)
    .sort((a, b) => b.issueDate.localeCompare(a.issueDate) || b.number.localeCompare(a.number));
  return {
    since,
    creditNotes: recent.length,
    creditedKobo: recent.reduce((s, n) => s - n.totalKobo, 0n).toString(),
    numbers: recent.slice(0, 5).map((n) => n.number),
  };
}
