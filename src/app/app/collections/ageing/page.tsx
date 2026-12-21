import { hasAnyPack } from "@/lib/access";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { EmptyState } from "@/components/empty-state";
import { Illustration } from "@/components/illustration";
import { PageHeader } from "@/components/page-header";
import { OrTooManyRows } from "@/app/app/_components/too-many-rows";
import { Status } from "@/components/status";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import {
  AGEING_BUCKETS,
  AGEING_BUCKET_LABEL,
  daysPastDueLabel,
  type AgedInvoice,
} from "@/lib/billing/ageing";
import { formatDate } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadAgeing, loadReminderPauses } from "@/server/business/collections/ageing-data";
import { loadClientNames } from "@/server/business/collections/payments-data";
import { AGEING_READERS } from "@/server/business/collections/reminders";
import { organisationToday } from "@/server/business/contracts-data";
import { getPageSession } from "@/server/identity/session";

import { RouteGate } from "../../_shell/slots";
import { AgeingTiles } from "../_components/ageing-tiles";

export const metadata: Metadata = { title: "Ageing" };

const PATH = "/app/collections/ageing";
const invoices = (n: number) => `${n} ${n === 1 ? "invoice" : "invoices"}`;

/**
 * Ageing by client (slice 6.8, decision 13): what each client owes by days past due, with a
 * drill-down to its invoices, worked out on read from invoice_balances in the company's calendar
 * day. Owner, admin and Finance (Collections); reminder pauses show beside each client.
 */
async function AgeingPage() {
  const session = await getPageSession();
  if (!session?.active || !hasAnyPack(session.active.access, AGEING_READERS)) {
    redirect(NO_ACCESS_PATH);
  }
  const { organisationId } = session.active;
  const supabase = await createServerSupabase();
  const today = await organisationToday(supabase, organisationId);
  const [{ ageing, balances }, names, pauses] = await Promise.all([
    loadAgeing(supabase, organisationId, { today }),
    loadClientNames(supabase, organisationId),
    loadReminderPauses(supabase, organisationId, { readable: true }),
  ]);
  const perClient = [...ageing.byClient.entries()]
    .map(([clientId, totals]) => ({
      clientId,
      name: names.get(clientId) ?? "Client",
      totals,
      invoices: ageing.invoices.filter((i) => i.clientId === clientId),
    }))
    .sort((a, b) => {
      const d = b.totals.overdue.kobo - a.totals.overdue.kobo;
      if (d !== 0n) return d > 0n ? 1 : -1;
      return a.name.localeCompare(b.name);
    });

  return (
    <>
      <PageHeader
        back={{ href: "/app/collections", label: "Collections" }}
        eyebrow="Collections"
        title="Ageing"
        description={`What each client owes by days past the due date, on ${formatDate(today)}. Reminders go by email from the daily job; pause them for a client on its Invoices tab.`}
      />
      <AgeingTiles ageing={ageing} />
      {perClient.length === 0 ? (
        <EmptyState
          illustration={<Illustration name="all-collected" size="empty" decorative />}
          message="Nothing is outstanding."
          noAction="Nothing is owed, so there is nothing to do here."
          help="money-in"
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0" data-testid="ageing-clients">
          {perClient.map((c) => {
            const paused = pauses.client(c.clientId);
            return (
              <li
                key={c.clientId}
                className="min-w-0 rounded-xl border border-line"
                data-testid="ageing-client"
              >
                <details>
                  <summary className="flex cursor-pointer flex-wrap items-baseline justify-between gap-2 p-4">
                    <span className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="font-semibold break-words">{c.name}</span>
                      {paused.paused ? <Status tone="pending">Reminders paused</Status> : null}
                    </span>
                    <span className="text-sm tabular-nums">
                      {formatNaira(c.totals.outstanding.kobo)} outstanding
                      {c.totals.overdue.count > 0
                        ? ` · ${formatNaira(c.totals.overdue.kobo)} overdue`
                        : ""}
                    </span>
                  </summary>
                  <div className="flex flex-col gap-3 border-t border-line p-4">
                    <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(min(100%,130px),1fr))] gap-3 text-sm">
                      {AGEING_BUCKETS.map((b) => (
                        <div key={b} className="flex flex-col gap-0.5">
                          <dt className="text-fg-muted">{AGEING_BUCKET_LABEL[b]}</dt>
                          <dd className="m-0 tabular-nums">
                            {formatNaira(c.totals.totals[b].kobo)}
                          </dd>
                        </div>
                      ))}
                    </dl>
                    <ul className="m-0 flex list-none flex-col gap-2 p-0">
                      {c.invoices.map((i) => (
                        <InvoiceRow
                          key={i.invoiceId}
                          invoice={i}
                          number={balances.get(i.invoiceId)?.number ?? "Invoice"}
                          paused={pauses.invoice(i.invoiceId).paused}
                        />
                      ))}
                    </ul>
                    <Link
                      href={`/app/clients/${c.clientId}?tab=invoices`}
                      className="text-[13px] font-semibold text-signal"
                    >
                      {c.name}: invoices and reminders
                    </Link>
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
      )}
      <p className="m-0 text-[13px] text-fg-muted">
        {invoices(ageing.outstanding.count)} outstanding across {perClient.length}{" "}
        {perClient.length === 1 ? "client" : "clients"}.
      </p>
    </>
  );
}

function InvoiceRow({
  invoice,
  number,
  paused,
}: {
  invoice: AgedInvoice;
  number: string;
  paused: boolean;
}) {
  return (
    <li
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line p-3 text-sm"
      data-testid="ageing-invoice"
    >
      <span className="flex min-w-0 flex-col gap-0.5">
        <Link href={`/app/invoices/${invoice.invoiceId}`} className="font-semibold">
          {number}
        </Link>
        <span className="text-xs text-fg-muted" data-testid="ageing-days">
          Due {formatDate(invoice.dueDate)} · {daysPastDueLabel(invoice.daysPastDue)} ·{" "}
          {AGEING_BUCKET_LABEL[invoice.bucket]}
          {paused ? " · reminders paused" : ""}
        </span>
      </span>
      <span className="tabular-nums" data-testid="ageing-outstanding">
        {formatNaira(invoice.outstandingKobo)}
      </span>
    </li>
  );
}

export default function Page() {
  return (
    <RouteGate href={PATH}>
      <OrTooManyRows render={() => AgeingPage()} />
    </RouteGate>
  );
}
