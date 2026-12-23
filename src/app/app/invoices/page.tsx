import { byHandNote } from "@/lib/billing/hand-payments";
import { hasAnyPack } from "@/lib/access";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { BillingTabs } from "@/components/billing-tabs";
import { FilterBar } from "@/components/dashboard/filter-bar";
import { EmptyState } from "@/components/empty-state";
import { Illustration } from "@/components/illustration";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/page-header";
import { MoneyInOverview, moneyInFilters } from "@/app/app/_components/money-in-overview";
import { OrTooManyRows } from "@/app/app/_components/too-many-rows";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import {
  anythingToBill,
  moneyInSentence,
  monthChoice,
  monthSpan,
} from "@/lib/billing/money-in-dashboard";
import { formatPeriod } from "@/lib/billing/pricing";
import { formatDate } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import { monthLabel, parseMonthParam } from "@/lib/revenue/costs";
import { cn } from "@/lib/utils";
import { SoloBankChangeBanner } from "@/components/solo-bank-change-banner";
import { createServerSupabase } from "@/lib/supabase/server";
import { listCreditNotes } from "@/server/business/collections/credit-notes-data";
import { loadClientNames, loadInvoiceBalances } from "@/server/business/collections/payments-data";
import { organisationToday } from "@/server/business/contracts-data";
import { INVOICE_READERS } from "@/server/business/invoicing/invoices";
import {
  INVOICE_FILTERS,
  invoiceStatus,
  listInvoices,
  type InvoiceFilter,
} from "@/server/business/invoicing/invoices-data";
import { loadNewInvoiceRoutes } from "@/server/business/invoicing/new-invoice";
import { loadMoneyIn } from "@/server/business/money-in-dashboard";
import { billingTabs } from "@/lib/nav";
import { getActiveCompany } from "@/server/identity/company-data";
import { getPageSession } from "@/server/identity/session";

import { canOpenPages } from "../_shell/can-open";
import { BusinessChain } from "../_shell/business-chain";
import { RouteGate } from "../_shell/slots";
import { InvoiceExportButton } from "./_components/invoice-export";
import { NewInvoiceMenu } from "./_components/new-invoice-menu";
import { StatusChip } from "./_components/status-chip";

export const metadata: Metadata = { title: "Invoices" };

const FILTER_LABELS: Record<InvoiceFilter, string> = {
  all: "All",
  draft: "Drafts",
  posted: "Posted",
  unpaid: "Unpaid",
  part_paid: "Part paid",
  overdue: "Overdue",
  paid: "Paid",
  credited: "Credited",
  discarded: "Discarded",
};

/** The buttons above the list; the filter bar's Status has every one. */
const QUICK_FILTERS: readonly InvoiceFilter[] = ["all", "draft", "posted", "overdue", "discarded"];

/** The invoices the table draws at once, newest first; the count and the sum cover them all. */
const ROWS_SHOWN = 500;

function one(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

/**
 * Invoices (slice 6.2): drafts made from the unbilled queue, and posted invoices with their number,
 * total, due date and status. Read under RLS (owner, admin, finance, ops_manager). Payments and
 * outstanding balances arrive with 6.5.
 */
async function InvoicesPage({
  searchParams,
}: {
  searchParams: PageProps<"/app/invoices">["searchParams"];
}) {
  const query = await searchParams;
  const session = await getPageSession();
  if (!session?.active || !hasAnyPack(session.active.access, INVOICE_READERS)) {
    redirect(NO_ACCESS_PATH);
  }
  const { organisationId, access } = session.active;
  const supabase = await createServerSupabase();
  const today = await organisationToday(supabase, organisationId);
  // Slice 11.8: in Simple mode Ready to bill is the first tab of this page.
  const company = await getActiveCompany();
  const tabs = billingTabs(access, company?.modules, company?.appMode);
  const rawFilter = one(query.filter);
  const filter: InvoiceFilter = (INVOICE_FILTERS as readonly string[]).includes(rawFilter)
    ? (rawFilter as InvoiceFilter)
    : "all";
  const [balances, clients, opens] = await Promise.all([
    loadInvoiceBalances(supabase, organisationId, { today }),
    loadClientNames(supabase, organisationId),
    canOpenPages("/app/unbilled", "/app/collections"),
  ]);
  // Slice 13.11: the filters only narrow, and only to a client the person can read; anything else
  // in the address is ignored.
  const thisMonth = `${today.slice(0, 7)}-01`;
  const month = monthChoice(parseMonthParam(one(query.month)), thisMonth);
  const askedClient = one(query.client);
  const askedName = clients.get(askedClient);
  const client = askedName === undefined ? null : { id: askedClient, name: askedName };
  const narrowed = month !== null || client !== null;
  const [rows, figures] = await Promise.all([
    listInvoices(supabase, organisationId, {
      filter,
      today,
      clientId: client?.id ?? null,
      issued: month ? monthSpan(month) : null,
      balances,
    }),
    loadMoneyIn(supabase, organisationId, {
      access,
      seesToBill: opens["/app/unbilled"],
      balances,
      client,
      month,
      thisMonth,
      today,
    }),
  ]);
  const href = (change: Record<string, string | null>) => {
    const p = new URLSearchParams();
    if (filter !== "all") p.set("filter", filter);
    if (month) p.set("month", month.slice(0, 7));
    if (client) p.set("client", client.id);
    for (const [k, v] of Object.entries(change)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    const search = p.toString();
    return search ? `/app/invoices?${search}` : "/app/invoices";
  };
  const byStatus = (f: InvoiceFilter) => href({ filter: f === "all" ? null : f });
  const shown = rows.slice(0, ROWS_SHOWN);
  const outstanding = rows.reduce((s, r) => s + r.outstandingKobo, 0n);
  // A company with nothing billed and nothing to bill sees the empty screen only.
  const started =
    rows.length > 0 ||
    narrowed ||
    filter !== "all" ||
    balances.length > 0 ||
    anythingToBill(figures.toBill);
  // Credit notes (slice 6.7): owner, admin and Finance read them.
  const creditNotes = hasAnyPack(access, ["owner", "super_admin", "admin", "finance"])
    ? await listCreditNotes(supabase, organisationId, { limit: 20 })
    : [];
  const drafted = Number(one(query.drafted));
  const newInvoice = company
    ? await loadNewInvoiceRoutes(supabase, organisationId, {
        access,
        modules: company.modules,
        appMode: company.appMode,
        today,
      })
    : [];

  return (
    <div className="flex flex-col gap-5">
      <BusinessChain
        current="invoices"
        known={
          client === null && !figures.toBill.hidden
            ? { toDraft: figures.toBill.toDraft }
            : undefined
        }
      />
      <BillingTabs tabs={tabs} current="/app/invoices" />
      <PageHeader
        title="Invoices"
        description={
          started
            ? moneyInSentence(figures)
            : "Drafts stay editable until you post them. A posted invoice has its number and never changes."
        }
        actions={
          newInvoice.length > 0 ? (
            <NewInvoiceMenu routes={newInvoice} />
          ) : opens["/app/unbilled"] && !tabs ? (
            // Reads invoices but doesn't draft them: the way to the queue stays.
            <Button asChild variant="outline" className="h-11 rounded-lg px-4">
              <Link href="/app/unbilled">See Ready to bill</Link>
            </Button>
          ) : null
        }
      />

      <SoloBankChangeBanner organisationId={organisationId} />

      {Number.isSafeInteger(drafted) && drafted > 0 ? (
        <p role="status" className="m-0 text-sm font-medium" data-testid="drafted-notice">
          {drafted} {drafted === 1 ? "draft" : "drafts"} made. Check each one, then post it.
        </p>
      ) : null}

      {started ? (
        <>
          <FilterBar
            label="Filter invoices"
            filters={[
              ...moneyInFilters({ month, thisMonth, client, clients, href }),
              {
                id: "status",
                label: "Status",
                value: filter,
                on: filter !== "all",
                options: INVOICE_FILTERS.map((f) => ({
                  value: f,
                  label: f === "all" ? "Any status" : FILTER_LABELS[f],
                  href: byStatus(f),
                })),
              },
            ]}
            clearHref={narrowed || filter !== "all" ? "/app/invoices" : undefined}
          />
          <MoneyInOverview
            figures={figures}
            ageingHref={opens["/app/collections"] ? "/app/collections/ageing" : undefined}
          />
          <p className="m-0 text-sm text-fg-muted">
            Drafts stay editable until you post them. A posted invoice has its number and never
            changes. Status changes the list below only
            {month ? "; a draft has no issue date, so it shows under All months" : ""}.
          </p>
        </>
      ) : null}

      <nav aria-label="Filter" className="flex flex-wrap gap-2">
        {QUICK_FILTERS.map((f) => (
          <Link
            key={f}
            href={byStatus(f)}
            aria-current={f === filter ? "page" : undefined}
            className={cn(
              "inline-flex h-9 items-center rounded-lg border px-3 text-[13px]",
              f === filter ? "border-foreground font-semibold" : "border-line text-fg-muted",
            )}
          >
            {FILTER_LABELS[f]}
          </Link>
        ))}
      </nav>

      {rows.length === 0 ? (
        <EmptyState
          illustration={<Illustration name="no-invoices" size="empty" decorative />}
          message={
            narrowed
              ? `No ${filter === "all" ? "" : `${FILTER_LABELS[filter].toLowerCase()} `}invoices${
                  client ? ` for ${client.name}` : ""
                }${month ? ` issued in ${monthLabel(month)}` : ""}. Show all invoices to see the rest.`
              : filter === "all"
                ? "No invoices yet. Draft them from approved work in Ready to bill."
                : `No ${FILTER_LABELS[filter].toLowerCase()} invoices. Show all invoices to see the rest.`
          }
          action={
            narrowed || filter !== "all" ? (
              <Button asChild variant="outline" className="h-11 rounded-lg px-5">
                <Link href="/app/invoices">Show all invoices</Link>
              </Button>
            ) : opens["/app/unbilled"] ? (
              <Button asChild className="h-11 rounded-lg px-5">
                <Link href="/app/unbilled">Open Ready to bill</Link>
              </Button>
            ) : undefined
          }
          noAction="Roles that can't open Ready to bill see the sentence only."
          help="bill-approved-work"
        />
      ) : (
        <>
          <div className="overflow-x-auto rounded-xl border border-line">
            <table className="w-full border-collapse text-sm" data-testid="invoice-list">
              <thead className="bg-surface text-left text-[13px] text-fg-muted">
                <tr>
                  <th scope="col" className="px-4 py-2.5 font-medium">
                    Invoice
                  </th>
                  <th scope="col" className="px-3 py-2.5 font-medium">
                    Client
                  </th>
                  <th scope="col" className="hidden px-3 py-2.5 font-medium md:table-cell">
                    Period
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right font-medium">
                    Total
                  </th>
                  <th
                    scope="col"
                    className="hidden px-3 py-2.5 text-right font-medium md:table-cell"
                  >
                    Outstanding
                  </th>
                  <th scope="col" className="hidden px-3 py-2.5 font-medium sm:table-cell">
                    Due
                  </th>
                  <th scope="col" className="px-4 py-2.5 font-medium">
                    Status
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id} className="border-t border-line" data-testid="invoice-row">
                    <td className="px-4 py-2.5 align-top whitespace-nowrap">
                      <Link href={`/app/invoices/${r.id}`} className="font-medium">
                        {r.number ?? "Draft"}
                      </Link>
                    </td>
                    <td className="px-3 py-2.5 align-top break-words">{r.clientName}</td>
                    <td className="hidden px-3 py-2.5 align-top whitespace-nowrap text-fg-muted md:table-cell">
                      {formatPeriod({ from: r.periodFrom, to: r.periodTo })}
                    </td>
                    <td className="px-3 py-2.5 text-right align-top whitespace-nowrap tabular-nums">
                      {formatNaira(r.totalKobo)}
                    </td>
                    <td className="hidden px-3 py-2.5 text-right align-top whitespace-nowrap tabular-nums md:table-cell">
                      {r.lifecycle === "posted" ? formatNaira(r.outstandingKobo) : "—"}
                    </td>
                    <td className="hidden px-3 py-2.5 align-top whitespace-nowrap sm:table-cell">
                      {r.dueDate ? formatDate(r.dueDate) : "—"}
                    </td>
                    <td className="px-4 py-2.5 align-top">
                      <StatusChip status={invoiceStatus(r, today)} />
                      {byHandNote(r.byHand) ? (
                        <span className="block text-xs text-fg-muted" data-testid="invoice-by-hand">
                          {byHandNote(r.byHand)}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="m-0 text-sm text-fg-muted" data-testid="invoice-list-sum">
            {rows.length.toLocaleString("en-NG")} {rows.length === 1 ? "invoice" : "invoices"}
            {rows.some((r) => r.lifecycle === "posted")
              ? ` · ${formatNaira(outstanding)} outstanding`
              : ""}
            .
            {rows.length > shown.length
              ? ` The newest ${ROWS_SHOWN} are listed and exported. Choose a month or a client to see older ones.`
              : ""}
          </p>
          <InvoiceExportButton ids={shown.map((r) => r.id)} />
        </>
      )}
      {creditNotes.length > 0 ? (
        <section aria-labelledby="credit-notes-heading" className="flex flex-col gap-2">
          <h2 id="credit-notes-heading" className="m-0 type-h3">
            Credit notes
          </h2>
          <ul
            className="m-0 flex list-none flex-col gap-1.5 p-0 text-sm"
            data-testid="credit-note-list"
          >
            {creditNotes.map((n) => (
              <li key={n.id} className="flex flex-wrap items-baseline justify-between gap-x-4">
                <span>
                  <Link href={`/app/invoices/${n.invoiceId}`} className="font-medium">
                    {n.number}
                  </Link>{" "}
                  <span className="text-fg-muted">
                    credits {n.invoiceNumber} · {n.clientName} · {formatDate(n.issueDate)}
                  </span>
                </span>
                <span className="tabular-nums">{formatNaira(n.totalKobo)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

export default function Page({
  searchParams,
}: {
  searchParams: PageProps<"/app/invoices">["searchParams"];
}) {
  return (
    <RouteGate href="/app/invoices">
      <OrTooManyRows render={() => InvoicesPage({ searchParams })} />
    </RouteGate>
  );
}
