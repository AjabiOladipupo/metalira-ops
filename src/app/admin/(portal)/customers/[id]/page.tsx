import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { DataTable } from "@/components/data-table";
import { KpiTile } from "@/components/kpi-tile";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { ADMIN_REFUSALS } from "@/lib/admin/refusals";
import {
  BUSINESS_TYPE_LABELS,
  CLIENT_INVOICE_LABELS,
  PAYROLL_RUN_STATUS_LABELS,
  planName,
  SUBSCRIPTION_INVOICE_KIND_LABELS,
  subscriptionStatusLabel,
} from "@/lib/admin/labels";
import { closureReasonLabel } from "@/lib/closure-reasons";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import { loadCustomer, type AdminCustomer } from "@/server/admin/customers";
import { requireAdmin } from "@/server/admin/session";

export const metadata: Metadata = { title: "Customer" };

const BACK = { href: "/admin/customers", label: "Customers" };

function when(at: string | null): string {
  return at ? formatDateTime(at) : "Never";
}

function Dl({ items }: { items: [string, React.ReactNode][] }) {
  return (
    <dl className="m-0 grid grid-cols-[minmax(8rem,auto)_1fr] gap-x-4 gap-y-2 text-sm">
      {items.map(([term, value]) => (
        <div key={term} className="contents">
          <dt className="text-fg-muted">{term}</dt>
          <dd className="m-0 min-w-0 break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3 rounded-xl border border-line p-4 sm:p-5">
      <h2 className="m-0 type-h3">{title}</h2>
      {children}
    </section>
  );
}

function counted(record: Record<string, number>, labels: Record<string, string>): string {
  const entries = Object.entries(record).filter(([, n]) => n > 0);
  if (entries.length === 0) return "None";
  return entries.map(([k, n]) => `${n} ${(labels[k] ?? k).toLowerCase()}`).join(", ");
}

function money(value: bigint | null): string {
  return value === null ? "Not shown" : formatNaira(value);
}

function CustomerView({ c }: { c: AdminCustomer }) {
  const s = c.subscription;
  const closing = c.closure !== null;
  return (
    <>
      <PageHeader
        back={BACK}
        title={c.name}
        description={`${BUSINESS_TYPE_LABELS[c.business_type] ?? c.business_type} company since ${formatDateTime(c.created_at).split(",")[0]}. Company details and counts only.`}
      />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,160px),1fr))] gap-3">
        <KpiTile label="Active workers" value={String(c.counts.active_workers)} />
        <KpiTile
          label="Managers signed in, 7 days"
          value={`${c.counts.managers_signed_in_7} of ${c.counts.managers}`}
          note={`${c.counts.managers_signed_in_30} in 30 days`}
        />
        <KpiTile label="Clock-ins, 7 days" value={String(c.counts.clock_ins_7)} />
        <KpiTile label="Sites" value={String(c.counts.sites)} />
        <KpiTile
          label="Lira questions this month"
          value={String(c.lira.this_month)}
          note={`${c.lira.last_30_days} in 30 days`}
        />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Subscription">
          {s ? (
            <Dl
              items={[
                [
                  "Status",
                  <Status
                    key="s"
                    tone={
                      closing ||
                      s.status === "read_only" ||
                      s.status === "grace" ||
                      s.status === "past_due"
                        ? "action"
                        : "done"
                    }
                  >
                    {subscriptionStatusLabel(s.status, closing)}
                  </Status>,
                ],
                ["Since", formatDate(s.status_since)],
                ["Plan", `${planName(s.plan_code)}, ${s.cycle}`],
                ...(s.chosen_plan_code
                  ? ([
                      ["Next plan", `${planName(s.chosen_plan_code)}, ${s.chosen_cycle ?? ""}`],
                    ] as [string, string][])
                  : []),
                ...(s.committed_workers !== null
                  ? ([["Committed workers", String(s.committed_workers)]] as [string, string][])
                  : []),
                [
                  "Trial",
                  `${formatDate(s.trial_started_on)} to ${formatDate(s.trial_ends_on)}${s.trial_extended ? ", extended" : ""}`,
                ],
                ...(s.period_start && s.period_end
                  ? ([
                      [
                        "Billing period",
                        `${formatDate(s.period_start)} to ${formatDate(s.period_end)}`,
                      ],
                    ] as [string, string][])
                  : []),
                ...(s.discount_bps
                  ? ([["Discount", `${(s.discount_bps / 100).toString()}%`]] as [string, string][])
                  : []),
              ]}
            />
          ) : (
            <p className="m-0 text-sm text-fg-muted">No subscription row.</p>
          )}
        </Card>
        <Card title="Owners, for contact">
          {c.owners.length === 0 ? (
            <p className="m-0 text-sm text-fg-muted">No owner.</p>
          ) : (
            <ul
              className="m-0 flex list-none flex-col gap-2 p-0 text-sm"
              data-testid="admin-customer-owners"
            >
              {c.owners.map((o) => (
                <li key={o.email} className="flex flex-col">
                  <span className="font-medium">{o.name ?? "No name given"}</span>
                  <a href={`mailto:${o.email}`} className="break-all">
                    {o.email}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Company">
          <Dl
            items={[
              ["Industry", c.industry ?? "Not given"],
              ["Head office", c.head_office_state ?? "Not given"],
              ["Set-up finished", c.setup_completed_at ? when(c.setup_completed_at) : "Not yet"],
              [
                "Expected workers",
                c.expected_workers === null ? "Not given" : String(c.expected_workers),
              ],
              [
                "Modules",
                (["shifts", "people", "payroll", "lira"] as const)
                  .map(
                    (m) =>
                      `${m === "lira" ? "Lira" : m[0]!.toUpperCase() + m.slice(1)} ${c.modules[m] ? "on" : "off"}`,
                  )
                  .join(", "),
              ],
              ...(c.closure
                ? ([
                    [
                      "Closed",
                      `${formatDate(c.closure.closed_on)}, data due for deletion ${formatDate(c.closure.deletion_due_on)}. Reason: ${closureReasonLabel(c.closure.reason)}`,
                    ],
                  ] as [string, string][])
                : []),
            ]}
          />
        </Card>
        <Card title="Activity">
          <Dl
            items={[
              ["Last manager sign-in", when(c.counts.last_sign_in_at)],
              ["Last manager action", when(c.counts.last_manager_action_at)],
              ["Last clock-in", when(c.counts.last_clock_in_at)],
              ["Workers", `${c.counts.active_workers} active, ${c.counts.ended_workers} ended`],
              ["Payroll runs", counted(c.payroll_runs, PAYROLL_RUN_STATUS_LABELS)],
              ["Client invoices", counted(c.client_invoices, CLIENT_INVOICE_LABELS)],
            ]}
          />
        </Card>
      </div>
      <section className="flex flex-col gap-3">
        <h2 className="m-0 type-h3">Subscription invoices</h2>
        {!c.amounts_shown ? (
          <p className="m-0 text-sm text-fg-muted">
            Amounts are shown to owner and billing admins.
          </p>
        ) : null}
        <DataTable
          caption="Subscription invoices"
          rows={c.subscription_invoices}
          getRowId={(i) => i.number}
          empty="No subscription invoice yet."
          columns={[
            {
              key: "number",
              header: "Invoice",
              cell: (i) => (
                <div className="flex flex-col">
                  <span>{i.number}</span>
                  <span className="text-xs text-fg-muted">
                    {SUBSCRIPTION_INVOICE_KIND_LABELS[i.kind] ?? i.kind}
                    {i.provider_env === "sandbox" ? " · sandbox" : ""}
                  </span>
                </div>
              ),
            },
            {
              key: "period",
              header: "Period",
              cell: (i) => `${formatDate(i.period_start)} to ${formatDate(i.period_end)}`,
            },
            { key: "due", header: "Due", cell: (i) => formatDate(i.due_date) },
            {
              key: "state",
              header: "Status",
              cell: (i) =>
                i.credited ? (
                  <Status tone="pending">Credited</Status>
                ) : i.paid_on ? (
                  <Status tone="done">Paid {formatDate(i.paid_on)}</Status>
                ) : (
                  <Status tone="action">Unpaid</Status>
                ),
            },
            { key: "total", header: "Total", kind: "money", cell: (i) => money(i.total_kobo) },
          ]}
        />
        {c.subscription_credit_notes.length > 0 ? (
          <DataTable
            caption="Credit notes"
            rows={c.subscription_credit_notes}
            getRowId={(n) => n.number}
            columns={[
              { key: "number", header: "Credit note", cell: (n) => n.number },
              { key: "invoice", header: "Invoice", cell: (n) => n.invoice_number ?? "" },
              { key: "date", header: "Date", cell: (n) => formatDate(n.issue_date) },
              { key: "refund", header: "Refund owed", cell: (n) => (n.refund_due ? "Yes" : "No") },
              { key: "total", header: "Total", kind: "money", cell: (n) => money(n.total_kobo) },
            ]}
          />
        ) : null}
      </section>
    </>
  );
}

async function CustomerInner({ params }: { params: PageProps<"/admin/customers/[id]">["params"] }) {
  await requireAdmin("read");
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const result = await loadCustomer(id);
  if (!result.ok) {
    if (result.code === "MLPAI") notFound();
    return (
      <>
        <PageHeader back={BACK} title="Customer" />
        <p className="m-0 text-sm" role="alert" data-testid="admin-customer-refused">
          {ADMIN_REFUSALS[result.code]}
        </p>
      </>
    );
  }
  return <CustomerView c={result.customer} />;
}

export default function AdminCustomerPage({ params }: PageProps<"/admin/customers/[id]">) {
  return (
    <Suspense fallback={<div aria-hidden className="h-48 rounded-xl bg-surface" />}>
      <CustomerInner params={params} />
    </Suspense>
  );
}
