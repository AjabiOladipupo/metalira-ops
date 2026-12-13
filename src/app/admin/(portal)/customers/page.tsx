import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { DataTable } from "@/components/data-table";
import { Field, SelectField } from "@/components/form";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { AT_RISK_LABELS } from "@/lib/admin/health";
import { companyLabelName } from "@/lib/admin/modules";
import { adminCan } from "@/lib/admin/roles";
import {
  BUSINESS_TYPE_LABELS,
  PLAN_NAMES,
  SUBSCRIPTION_STATUS_LABELS,
  subscriptionStatusLabel,
} from "@/lib/admin/labels";
import { formatDate, formatDateTime } from "@/lib/dates";
import {
  BUSINESS_TYPES,
  CUSTOMER_STATUSES,
  customerFilters,
  loadCustomers,
  type CustomerFilters,
  type CustomerRow,
} from "@/server/admin/customers";
import { requireAdmin } from "@/server/admin/session";
import { PLAN_CODES } from "@/lib/subscriptions/plans";

import { HealthBadge } from "./_components/health-badge";

export const metadata: Metadata = { title: "Customers" };

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function query(filters: CustomerFilters, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.status) params.set("status", filters.status);
  if (filters.plan) params.set("plan", filters.plan);
  if (filters.type) params.set("type", filters.type);
  if (filters.risk) params.set("risk", "1");
  for (const [k, v] of Object.entries(extra)) params.set(k, v);
  const s = params.toString();
  return s ? `?${s}` : "";
}

function dayOf(at: string | null): string {
  return at ? (formatDateTime(at).split(",")[0] ?? "") : "Never";
}

function renewal(r: CustomerRow): string {
  if (r.closing) return "Closing";
  if (r.status === "trialing" && r.trialEndsOn) return `Trial ends ${formatDate(r.trialEndsOn)}`;
  if (r.periodEnd) return `Period ends ${formatDate(r.periodEnd)}`;
  return "";
}

async function CustomersInner({
  searchParams,
}: {
  searchParams: PageProps<"/admin/customers">["searchParams"];
}) {
  const admin = await requireAdmin("read");
  const raw = await searchParams;
  const filters = customerFilters.parse({
    q: first(raw.q),
    status: first(raw.status),
    plan: first(raw.plan),
    type: first(raw.type),
    risk: first(raw.risk),
    after: first(raw.after),
    afterId: first(raw.afterId),
  });
  const { rows, next } = await loadCustomers(filters);
  const paged = Boolean(filters.after);
  return (
    <>
      <PageHeader
        title="Customers"
        description="Every customer company with its plan, subscription and health. Counts only."
        actions={
          <div className="flex flex-wrap gap-2">
            {/* Slice AP.4: the list with these filters as CSV (logged, 10 an hour). */}
            <Button asChild variant="outline" className="h-11 px-5">
              <a
                href={`/admin/customers/export${query({ ...filters, after: undefined, afterId: undefined })}`}
                download
                data-testid="admin-customers-export"
              >
                Export CSV
              </a>
            </Button>
            {adminCan(admin.role, "provision") ? (
              <Button asChild className="h-11 px-5">
                <Link href="/admin/customers/new">New company</Link>
              </Button>
            ) : null}
          </div>
        }
      />
      <form
        method="get"
        action="/admin/customers"
        aria-label="Filter customers"
        className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] items-end gap-3"
      >
        <Field
          label="Company name"
          name="q"
          type="search"
          defaultValue={filters.q ?? ""}
          maxLength={100}
          autoComplete="off"
        />
        <SelectField
          label="Subscription"
          name="status"
          defaultValue={filters.status ?? ""}
          placeholder="Any"
          options={CUSTOMER_STATUSES.map((value) => ({
            value,
            label: SUBSCRIPTION_STATUS_LABELS[value] ?? value,
          }))}
        />
        <SelectField
          label="Plan"
          name="plan"
          defaultValue={filters.plan ?? ""}
          placeholder="Any"
          options={PLAN_CODES.map((value) => ({ value, label: PLAN_NAMES[value] ?? value }))}
        />
        <SelectField
          label="Business type"
          name="type"
          defaultValue={filters.type ?? ""}
          placeholder="Any"
          options={BUSINESS_TYPES.map((value) => ({
            value,
            label: BUSINESS_TYPE_LABELS[value] ?? value,
          }))}
        />
        <label className="flex h-11 items-center gap-2 text-sm font-medium">
          <input type="checkbox" name="risk" value="1" defaultChecked={Boolean(filters.risk)} />
          At risk only
        </label>
        <div className="flex gap-2">
          <Button type="submit" className="h-11 px-5">
            Show
          </Button>
          <Button asChild variant="outline" className="h-11 px-4">
            <Link href="/admin/customers">Clear</Link>
          </Button>
        </div>
      </form>
      <DataTable
        caption="Customers"
        rows={rows}
        getRowId={(r) => r.id}
        empty="No company matches these filters."
        columns={[
          {
            key: "name",
            header: "Company",
            cell: (r) => (
              <div className="flex min-w-40 flex-col">
                <Link href={`/admin/customers/${r.id}`}>{r.name}</Link>
                <span className="text-xs text-fg-muted">
                  {BUSINESS_TYPE_LABELS[r.businessType] ?? r.businessType} · since{" "}
                  {dayOf(r.createdAt)}
                  {r.isMine ? " · your company" : ""}
                </span>
                {r.hold || r.labels.length > 0 ? (
                  <span className="text-xs font-medium" data-testid="admin-customer-flags">
                    {[
                      r.hold === "ban" ? "Banned" : r.hold === "suspend" ? "Suspended" : null,
                      ...r.labels.map((l) => companyLabelName(l, l)),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                ) : null}
              </div>
            ),
          },
          {
            key: "plan",
            header: "Plan",
            cell: (r) => (
              <div className="flex flex-col">
                <span>
                  {PLAN_NAMES[r.planCode ?? ""] ?? "None"}
                  {r.cycle === "annual" ? ", annual" : ""}
                </span>
                <span className="text-xs text-fg-muted">
                  {subscriptionStatusLabel(r.status, r.closing)}
                </span>
              </div>
            ),
          },
          { key: "renewal", header: "Dates", cell: (r) => renewal(r) },
          {
            key: "workers",
            header: "Active workers",
            kind: "number",
            cell: (r) => r.activeWorkers,
          },
          {
            key: "managers",
            header: "Managers signed in, 30 days",
            kind: "number",
            cell: (r) => `${r.managersSignedIn30} of ${r.managers}`,
          },
          { key: "active", header: "Last activity", cell: (r) => dayOf(r.lastActivityAt) },
          { key: "health", header: "Health", cell: (r) => <HealthBadge health={r.health} /> },
          {
            key: "risk",
            header: "At risk",
            cell: (r) =>
              r.health.atRisk ? r.health.reasons.map((c) => AT_RISK_LABELS[c]).join(", ") : "No",
          },
        ]}
      />
      <div className="flex flex-wrap gap-4 text-sm" data-testid="admin-customers-paging">
        <span className="text-fg-muted">
          {rows.length} {rows.length === 1 ? "company" : "companies"}
          {filters.risk ? " at risk" : paged || next ? " on this page" : ""}
        </span>
        {paged ? <Link href={`/admin/customers${query(filters)}`}>First page</Link> : null}
        {next ? (
          <Link
            href={`/admin/customers${query(filters, { after: next.after, afterId: next.afterId })}`}
          >
            Next page
          </Link>
        ) : null}
      </div>
    </>
  );
}

export default function AdminCustomersPage({ searchParams }: PageProps<"/admin/customers">) {
  return (
    <Suspense fallback={<div aria-hidden className="h-48 rounded-xl bg-surface" />}>
      <CustomersInner searchParams={searchParams} />
    </Suspense>
  );
}
