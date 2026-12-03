import type { Ageing } from "./ageing";

/**
 * The collections call list (docs/LIRA.md stage 2 decision 22): the clients with something
 * overdue, ordered by how much is overdue, then by how late the oldest overdue invoice is, with
 * clients whose reminders are paused after all the others.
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
  /** Reminders to this client are paused (Ageing screen): listed after every unpaused client. */
  remindersPaused: boolean;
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
  options: {
    /** Whether reminders to the client are paused; none are when absent. */
    paused?: (clientId: string) => boolean;
    limit?: number;
  } = {},
): CallList {
  const paused = options.paused ?? (() => false);
  const limit = options.limit ?? CALL_LIST_LIMIT;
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
          remindersPaused: paused(clientId),
        } satisfies CallListRow,
      };
    })
    .sort((a, b) => {
      // A paused client is someone the company chose not to chase for now: list it last.
      if (a.row.remindersPaused !== b.row.remindersPaused) return a.row.remindersPaused ? 1 : -1;
      if (a.sortKobo !== b.sortKobo) return a.sortKobo > b.sortKobo ? -1 : 1;
      if (a.row.oldestDaysPastDue !== b.row.oldestDaysPastDue) {
        return b.row.oldestDaysPastDue - a.row.oldestDaysPastDue;
      }
      return a.row.client.localeCompare(b.row.client);
    })
    .map((r) => r.row);
  return { clients: rows.slice(0, limit), more: Math.max(0, rows.length - limit) };
}
