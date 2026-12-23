import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { canSeeArea, hasAnyPack, type Access } from "@/lib/access";
import {
  moneyInFigures,
  monthSpan,
  receivedMonths,
  toBillOf,
  type MoneyInFigures,
  type Received,
  type ToBill,
} from "@/lib/billing/money-in-dashboard";
import { defaultUpTo } from "@/lib/billing/unbilled";
import { toKobo } from "@/lib/money";
import type { Month } from "@/lib/revenue/costs";
import { PAYMENT_READERS } from "@/server/reports/access";
import { readAllPages } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

import {
  PaymentsReadError,
  paymentsInMonth,
  type InvoiceBalance,
} from "./collections/payments-data";
import { loadUnbilledQueue } from "./invoicing/unbilled";

/**
 * Slice 13.11: reads for the dashboard on Invoices and Money in, with the person's own client under
 * RLS. Payments and the unbilled queue are read only for a role that sees them on their own screens.
 */

type Client = SupabaseClient<Database>;

/** A read that failed or stopped short hides its figure; logged by name only. */
async function orHidden<T extends { hidden: null }>(
  name: string,
  read: () => Promise<T>,
): Promise<T | { hidden: "incomplete" }> {
  try {
    return await read();
  } catch (e) {
    console.error(`money_in.read_failed: ${name} ${e instanceof Error ? e.name : "unknown"}`);
    return { hidden: "incomplete" };
  }
}

/** Confirmed payments by the month of their bank value date, every row (`paymentsInMonth`). */
export async function loadReceived(
  supabase: Client,
  organisationId: string,
  options: { months: readonly Month[]; clientId: string | null },
): Promise<Received> {
  const [first, last] = [options.months[0], options.months.at(-1)];
  if (!first || !last) throw new RangeError("Received needs a month");
  const { data, error } = await readAllPages(
    (after, limit) => {
      let query = supabase
        .from("payment_facts")
        .select("id, confirmation, amount_kobo::text, value_date")
        .eq("organisation_id", organisationId)
        .eq("seen", true)
        .gte("value_date", first)
        .lte("value_date", monthSpan(last).to);
      if (options.clientId) query = query.eq("client_id", options.clientId);
      if (after) query = query.gt("id", after);
      return query
        .order("id")
        .limit(limit)
        .overrideTypes<
          { id: string; confirmation: string; amount_kobo: string; value_date: string }[],
          { merge: false }
        >();
    },
    (p) => p.id,
  );
  if (error) throw new PaymentsReadError("payments", error.code);
  return {
    hidden: null,
    months: options.months.map((month) => {
      const m = paymentsInMonth(data, month.slice(0, 7));
      return { month, kobo: toKobo(m.paymentsKobo), payments: m.paymentsConfirmed };
    }),
  };
}

/** Whether payments are shown to this person: the report downloads' own rule. */
export function seesPayments(access: Access): boolean {
  return hasAnyPack(access, PAYMENT_READERS) && canSeeArea(access, "collections");
}

export async function loadMoneyIn(
  supabase: Client,
  organisationId: string,
  options: {
    access: Access;
    /** Whether the person opens Ready to bill (`canOpenPages`). */
    seesToBill: boolean;
    /** Every posted invoice's balance, already read. */
    balances: readonly InvoiceBalance[];
    client: { id: string; name: string } | null;
    month: Month | null;
    thisMonth: Month;
    today: string;
  },
): Promise<MoneyInFigures> {
  const { month, thisMonth, today, client } = options;
  const upTo = defaultUpTo(today);
  const [received, toBill] = await Promise.all([
    seesPayments(options.access)
      ? orHidden(
          "payments",
          () =>
            loadReceived(supabase, organisationId, {
              months: receivedMonths(month ?? thisMonth),
              clientId: client?.id ?? null,
            }) as Promise<Extract<Received, { hidden: null }>>,
        )
      : ({ hidden: "role" } as const),
    options.seesToBill
      ? orHidden("unbilled", async (): Promise<Extract<ToBill, { hidden: null }>> => {
          const queue = await loadUnbilledQueue(supabase, organisationId, {
            upTo,
            billToToday: false,
            ...(client ? { clientIds: [client.id] } : {}),
          });
          return { hidden: null, ...toBillOf(queue, { client: client !== null }) };
        })
      : ({ hidden: "role" } as const),
  ]);
  return moneyInFigures({
    balances: options.balances,
    received,
    toBill,
    clientId: client?.id ?? null,
    clientName: client?.name ?? null,
    month,
    thisMonth,
    today,
  });
}
