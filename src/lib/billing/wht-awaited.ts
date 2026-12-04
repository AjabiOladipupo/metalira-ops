import type { Kobo } from "@/lib/money";

import { daysBetween } from "./ageing";

/**
 * WHT awaited by client (docs/LIRA.md L2.10, decision 26): from the WHT credit-note tracker's own
 * rows (slice 6.7, `loadWhtTracker`), the allocations whose WHT no standing WHT credit note covers
 * yet, grouped by client, the client waiting longest first. Pure and tested: the per-client totals
 * are the sum of the tracker's whole-kobo `whtKobo`, never worked out from rates here.
 *
 * Nothing here is a tax rule: which WHT a client owes a credit note for is the tracker's (and the
 * accountant's) answer, recorded when the payment was matched.
 */

export interface WhtAwaitedRowInput {
  clientId: string;
  clientName: string;
  invoiceNumber: string;
  /** The day the payment reached the bank (or credit was applied). */
  date: string;
  whtKobo: Kobo;
  /** What is still awaited (AC.1 money review M2: recorded less the note's share); whtKobo when absent. */
  awaitedKobo?: Kobo;
  state: "awaited" | "short" | "received" | "waiting_on_note";
}

export interface WhtAwaitedClient {
  client: string;
  /** Allocations not yet covered by a WHT credit note. */
  allocations: number;
  awaitedKobo: string;
  /** The oldest of them: its payment date, how long ago, and its invoice. */
  oldestDate: string;
  oldestDaysWaiting: number;
  oldestInvoice: string | null;
  /** Up to 5 invoice numbers whose WHT is awaited, oldest first. */
  invoices: string[];
}

export interface WhtAwaited {
  today: string;
  clients: WhtAwaitedClient[];
  /** Clients beyond the first `limit`. */
  more: number;
  /** Every client together. */
  allocations: number;
  awaitedKobo: string;
}

export const WHT_AWAITED_CLIENT_LIMIT = 25;
const INVOICES_PER_CLIENT = 5;

export function whtAwaitedByClient(
  rows: readonly WhtAwaitedRowInput[],
  today: string,
  limit = WHT_AWAITED_CLIENT_LIMIT,
): WhtAwaited {
  const groups = new Map<string, { client: string; rows: WhtAwaitedRowInput[] }>();
  for (const row of rows) {
    if (row.state === "received") continue;
    const g = groups.get(row.clientId) ?? { client: row.clientName, rows: [] };
    g.rows.push(row);
    groups.set(row.clientId, g);
  }
  let allocations = 0;
  let total = 0n;
  const clients = [...groups.values()].map(({ client, rows: own }) => {
    own.sort(
      (a, b) => a.date.localeCompare(b.date) || a.invoiceNumber.localeCompare(b.invoiceNumber),
    );
    const sum = own.reduce((s, r) => s + (r.awaitedKobo ?? r.whtKobo), 0n);
    allocations += own.length;
    total += sum;
    const oldest = own[0]!;
    return {
      client,
      allocations: own.length,
      awaitedKobo: sum.toString(),
      oldestDate: oldest.date,
      oldestDaysWaiting: Math.max(0, daysBetween(oldest.date, today)),
      oldestInvoice: oldest.invoiceNumber || null,
      invoices: [...new Set(own.map((r) => r.invoiceNumber).filter(Boolean))].slice(
        0,
        INVOICES_PER_CLIENT,
      ),
    };
  });
  clients.sort(
    (a, b) => a.oldestDate.localeCompare(b.oldestDate) || a.client.localeCompare(b.client, "en"),
  );
  return {
    today,
    clients: clients.slice(0, limit),
    more: Math.max(0, clients.length - limit),
    allocations,
    awaitedKobo: total.toString(),
  };
}
