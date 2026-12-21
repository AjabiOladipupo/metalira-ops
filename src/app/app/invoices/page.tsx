import { hasAnyPack } from "@/lib/access";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { BillingTabs } from "@/components/billing-tabs";
import { EmptyState } from "@/components/empty-state";
import { Illustration } from "@/components/illustration";
import { Button } from "@/components/ui/button";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { formatPeriod } from "@/lib/billing/pricing";
import { formatDate } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import { cn } from "@/lib/utils";
import { SoloBankChangeBanner } from "@/components/solo-bank-change-banner";
import { createServerSupabase } from "@/lib/supabase/server";
import { listCreditNotes } from "@/server/business/collections/credit-notes-data";
import { organisationToday } from "@/server/business/contracts-data";
import { isServicesCompany } from "@/server/business/invoicing/deposits-data";
import { INVOICE_DRAFTERS, INVOICE_READERS } from "@/server/business/invoicing/invoices";
import {
  INVOICE_FILTERS,
  invoiceStatus,
  listInvoices,
  type InvoiceFilter,
} from "@/server/business/invoicing/invoices-data";
import { billingTabs } from "@/lib/nav";
import { getActiveCompany } from "@/server/identity/company-data";
import { getPageSession } from "@/server/identity/session";

import { canOpenPages } from "../_shell/can-open";
import { BusinessChain } from "../_shell/business-chain";
import { RouteGate } from "../_shell/slots";
import { InvoiceExportButton } from "./_components/invoice-export";
import { StatusChip } from "./_components/status-chip";

export const metadata: Metadata = { title: "Invoices" };

const FILTER_LABELS: Record<InvoiceFilter, string> = {
  all: "All",
  draft: "Drafts",
  posted: "Posted",
  overdue: "Overdue",
  discarded: "Discarded",
};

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
  const rows = await listInvoices(supabase, organisationId, { filter, today });
  // Credit notes (slice 6.7): owner, admin and Finance read them.
  const creditNotes = hasAnyPack(access, ["owner", "super_admin", "admin", "finance"])
    ? await listCreditNotes(supabase, organisationId, { limit: 20 })
    : [];
  const drafted = Number(one(query.drafted));
  // FP.5: deposit invoices are for services companies, drafted by invoice drafters.
  const canDeposit =
    hasAnyPack(access, INVOICE_DRAFTERS) && (await isServicesCompany(supabase, organisationId));
  const canBill = await canOpenPages("/app/unbilled");

  return (
    <div className="flex flex-col gap-5">
      <BusinessChain current="invoices" />
      <BillingTabs tabs={tabs} current="/app/invoices" />
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1.5">
          <h1 className="m-0 type-h1">Invoices</h1>
          <p className="m-0 type-body-lg text-fg-muted">
            Drafts stay editable until you post them. A posted invoice has its number and never
            changes.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canDeposit ? (
            <Link
              href="/app/invoices/new-deposit"
              className="inline-flex h-10 items-center rounded-lg border border-line px-4 text-sm font-medium"
            >
              New deposit invoice
            </Link>
          ) : null}
          <Link
            href="/app/unbilled"
            className="inline-flex h-10 items-center rounded-lg border border-line px-4 text-sm font-medium"
          >
            Draft from unbilled work
          </Link>
        </div>
      </header>

      <SoloBankChangeBanner organisationId={organisationId} />

      {Number.isSafeInteger(drafted) && drafted > 0 ? (
        <p role="status" className="m-0 text-sm font-medium" data-testid="drafted-notice">
          {drafted} {drafted === 1 ? "draft" : "drafts"} made. Check each one, then post it.
        </p>
      ) : null}

      <nav aria-label="Filter" className="flex flex-wrap gap-2">
        {INVOICE_FILTERS.map((f) => (
          <Link
            key={f}
            href={f === "all" ? "/app/invoices" : `/app/invoices?filter=${f}`}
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
            filter === "all"
              ? "No invoices yet. Draft them from approved work in Ready to bill."
              : `No ${FILTER_LABELS[filter].toLowerCase()} invoices. Show all invoices to see the rest.`
          }
          action={
            filter !== "all" ? (
              <Button asChild variant="outline" className="h-11 rounded-lg px-5">
                <Link href="/app/invoices">Show all invoices</Link>
              </Button>
            ) : canBill["/app/unbilled"] ? (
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
                {rows.map((r) => (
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
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <InvoiceExportButton ids={rows.map((r) => r.id)} />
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
      <InvoicesPage searchParams={searchParams} />
    </RouteGate>
  );
}
