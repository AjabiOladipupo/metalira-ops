import type { Ageing } from "./ageing";

/**
 * The collections call list (docs/LIRA.md stage 2 decision 22): the clients with something
 * overdue, ordered by how much is overdue, then by how late the oldest overdue invoice is.
 *
 * Totals are the ageing engine's own per-client totals (`ageingBuckets`), passed through as
 * whole-kobo text, never added up again here. No contact details: a person makes the call.
 */

export interface CallListRow {
  client: string;
  overdueInvoices: number;
  overdueKobo: string;
  /** Everything the client owes, due or not. */
  outstandingInvoices: number;
  outstandingKobo: string;
  /** Days past due of the client's oldest overdue invoice. */
  oldestDaysPastDue: number;
  /** That invoice's number ("INV-0412"), if known. */
  oldestInvoice: string | null;
}

export interface CallList {
  clients: CallListRow[];
  /** Clients with something overdue beyond the first `limit`. */
  more: number;
}

/** At most this many clients are listed; the Ageing screen shows the rest. */
export const CALL_LIST_LIMIT = 25;

export function callList(
  ageing: Ageing,
  clientName: (clientId: string) => string,
  invoiceNumber: (invoiceId: string) => string | null,
  limit = CALL_LIST_LIMIT,
): CallList {
  // ageing.invoices is oldest due date first, so the first overdue one per client is its oldest.
  const oldest = new Map<string, { days: number; invoiceId: string }>();
  for (const inv of ageing.invoices) {
    if (inv.bucket === "not_due" || oldest.has(inv.clientId)) continue;
    oldest.set(inv.clientId, { days: inv.daysPastDue, invoiceId: inv.invoiceId });
  }
  const rows = [...ageing.byClient.entries()]
    .filter(([, c]) => c.overdue.count > 0)
    .map(([clientId, c]) => {
      const first = oldest.get(clientId);
      return {
        sortKobo: c.overdue.kobo,
        row: {
          client: clientName(clientId),
          overdueInvoices: c.overdue.count,
          overdueKobo: c.overdue.kobo.toString(),
          outstandingInvoices: c.outstanding.count,
          outstandingKobo: c.outstanding.kobo.toString(),
          oldestDaysPastDue: first?.days ?? 0,
          oldestInvoice: first ? invoiceNumber(first.invoiceId) : null,
        } satisfies CallListRow,
      };
    })
    .sort((a, b) => {
      if (a.sortKobo !== b.sortKobo) return a.sortKobo > b.sortKobo ? -1 : 1;
      if (a.row.oldestDaysPastDue !== b.row.oldestDaysPastDue) {
        return b.row.oldestDaysPastDue - a.row.oldestDaysPastDue;
      }
      return a.row.client.localeCompare(b.row.client);
    })
    .map((r) => r.row);
  return { clients: rows.slice(0, limit), more: Math.max(0, rows.length - limit) };
}
