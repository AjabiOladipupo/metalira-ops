/**
 * Slice 13.11 (money review L5): the figures at the top of Invoices and Money in, as Finance reads
 * them, for the suites that already make the document in question (credit notes, deposits, VAT
 * withheld, milestones, rebilled costs).
 */
import { accessFromRole } from "@/lib/access";
import { receivedNow } from "@/lib/billing/money-in-dashboard";
import { organisationToday } from "@/server/business/contracts-data";
import { loadInvoiceBalances } from "@/server/business/collections/payments-data";
import { loadMoneyIn } from "@/server/business/money-in-dashboard";

import type { Client } from "./supabase";

export async function moneyIn(
  client: Client,
  organisationId: string,
  options: { clientId?: string; month?: string } = {},
) {
  const today = await organisationToday(client, organisationId);
  const f = await loadMoneyIn(client, organisationId, {
    access: accessFromRole("finance"),
    seesToBill: true,
    balances: await loadInvoiceBalances(client, organisationId, { today }),
    client: options.clientId ? { id: options.clientId, name: "The client" } : null,
    month: options.month ?? null,
    thisMonth: `${today.slice(0, 7)}-01`,
    today,
  });
  if (f.toBill.hidden || f.received.hidden) throw new Error("a figure is hidden");
  return {
    owedKobo: f.ageing.outstanding.kobo,
    overdueKobo: f.ageing.overdue.kobo,
    /** The month asked about, else this month. */
    receivedKobo: receivedNow(f)?.kobo,
    /** All six months of the chart. */
    receivedAllKobo: f.received.months.reduce((s, m) => s + m.kobo, 0n),
    toBill: f.toBill,
  };
}
