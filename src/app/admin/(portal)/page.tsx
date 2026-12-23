import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { DataTable } from "@/components/data-table";
import { KpiTile } from "@/components/kpi-tile";
import { PageHeader } from "@/components/page-header";
import { AT_RISK_LABELS } from "@/lib/admin/health";
import {
  adminMonthLabel,
  adminWeekLabel,
  barPercent,
  PLAN_NAMES,
  subscriptionStatusLabel,
} from "@/lib/admin/labels";
import { closureReasonLabel } from "@/lib/closure-reasons";
import { formatNaira } from "@/lib/money";
import {
  loadAdminOverview,
  loadAtRiskCustomers,
  type AdminRevenue,
  type CustomerRow,
} from "@/server/admin/customers";
import { loadActivationFunnel } from "@/server/admin/activation";
import {
  chatFilesNearlyFull,
  chatSignalsNearlyOut,
  databaseNearlyFull,
  loadChatFilesHealth,
} from "@/server/admin/platform";
import { requireAdmin } from "@/server/admin/session";

import { ActivationFunnel } from "./_components/activation";
import { ChatFilesAlert, ChatSignalsAlert, DatabaseAlert } from "./_components/chat-files-alert";
import { HealthBadge } from "./customers/_components/health-badge";

export const metadata: Metadata = { title: "Overview" };

const AT_RISK_SHOWN = 20;

function Bar({ percent, label }: { percent: number; label: string }) {
  return (
    <div className="flex items-center gap-2">
      <div
        className="h-2 w-24 shrink-0 overflow-hidden rounded-full bg-surface sm:w-40"
        aria-hidden
      >
        <div className="h-full rounded-full bg-foreground" style={{ width: `${percent}%` }} />
      </div>
      <span className="tabular-nums">{label}</span>
    </div>
  );
}

function Section({
  title,
  description,
  children,
  testId,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <section className="flex flex-col gap-3" data-testid={testId}>
      <div className="flex flex-col gap-1">
        <h2 className="m-0 type-h3">{title}</h2>
        {description ? <p className="m-0 text-sm text-fg-muted">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

function AtRiskList({ rows, truncated }: { rows: CustomerRow[]; truncated: boolean }) {
  const atRisk = rows
    .filter((r) => r.health.atRisk)
    .sort((a, b) => a.health.score - b.health.score || a.name.localeCompare(b.name));
  return (
    <Section
      title={`${atRisk.length} at risk`}
      description="Sign-ins or clock-ins dropped against their own recent weeks, a payment overdue or read-only, or a trial ending with no plan."
      testId="admin-at-risk"
    >
      <DataTable
        caption="Companies at risk"
        rows={atRisk.slice(0, AT_RISK_SHOWN)}
        getRowId={(r) => r.id}
        maxHeight="28rem"
        empty="No company is at risk now."
        columns={[
          {
            key: "name",
            header: "Company",
            cell: (r) => <Link href={`/admin/customers/${r.id}`}>{r.name}</Link>,
          },
          {
            key: "status",
            header: "Subscription",
            cell: (r) => subscriptionStatusLabel(r.status, r.closing),
          },
          { key: "health", header: "Health", cell: (r) => <HealthBadge health={r.health} /> },
          {
            key: "why",
            header: "Why",
            cell: (r) => r.health.reasons.map((code) => AT_RISK_LABELS[code]).join(", "),
          },
        ]}
      />
      <div className="flex flex-wrap gap-4 text-sm">
        {atRisk.length > AT_RISK_SHOWN ? (
          <span className="text-fg-muted">Showing the {AT_RISK_SHOWN} lowest scores.</span>
        ) : null}
        {truncated ? (
          <span className="text-fg-muted">More than 500 companies are at risk.</span>
        ) : null}
        <Link href="/admin/customers?risk=1">Every company at risk</Link>
      </div>
    </Section>
  );
}

function RevenueSection({ revenue }: { revenue: AdminRevenue }) {
  const thisMonth = revenue.months.at(-1);
  const empty = revenue.to_date.total === 0n;
  const plans = Object.entries(revenue.mrr.by_plan);
  return (
    <Section
      title="Revenue"
      description="Live payments of Metalira's subscription invoices, less refunds by credit note. Before VAT unless marked; Lira packs apart; trials bring in nothing."
      testId="admin-revenue"
    >
      {empty ? (
        <p className="m-0 text-sm text-fg-muted" data-testid="admin-revenue-empty">
          ₦0 until subscription payments start.
        </p>
      ) : null}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] gap-3">
        <KpiTile
          variant="filled"
          label="Collected to date"
          value={formatNaira(revenue.to_date.net, { whole: true })}
          note={`Plus ${formatNaira(revenue.to_date.vat, { whole: true })} VAT`}
        />
        <KpiTile
          variant="filled"
          label="Collected this month"
          value={formatNaira(thisMonth?.net ?? 0n, { whole: true })}
          note={`Plus ${formatNaira(thisMonth?.vat ?? 0n, { whole: true })} VAT`}
        />
        <KpiTile
          variant="filled"
          label="Waiting for review"
          value={formatNaira(revenue.to_review.amount, { whole: true })}
          note={`${revenue.to_review.count} ${revenue.to_review.count === 1 ? "payment" : "payments"} not in Collected`}
        />
        <KpiTile
          variant="filled"
          label="Monthly recurring revenue"
          value={formatNaira(revenue.mrr.total, { whole: true })}
          note={`${revenue.mrr.companies} paying ${revenue.mrr.companies === 1 ? "company" : "companies"}, annual as a twelfth`}
        />
        <KpiTile
          variant="filled"
          label="Lira packs to date"
          value={formatNaira(revenue.to_date.packs_net, { whole: true })}
          note="Before VAT, not in recurring revenue"
        />
      </div>
      <DataTable
        caption="Monthly recurring revenue by plan"
        rows={plans}
        getRowId={([code]) => code}
        columns={[
          { key: "plan", header: "Plan", cell: ([code]) => PLAN_NAMES[code] ?? code },
          {
            key: "mrr",
            header: "Recurring a month",
            kind: "money",
            cell: ([, value]) => formatNaira(value, { whole: true }),
          },
        ]}
      />
      <DataTable
        caption="Revenue by month"
        rows={[...revenue.months].reverse()}
        getRowId={(m) => m.month}
        columns={[
          { key: "month", header: "Month", cell: (m) => adminMonthLabel(m.month) },
          {
            key: "subs",
            header: "Subscriptions",
            kind: "money",
            cell: (m) => formatNaira(m.subscriptions_net, { whole: true }),
          },
          {
            key: "packs",
            header: "Lira packs",
            kind: "money",
            cell: (m) => formatNaira(m.packs_net, { whole: true }),
          },
          {
            key: "net",
            header: "Collected",
            kind: "money",
            cell: (m) => formatNaira(m.net, { whole: true }),
          },
          {
            key: "vat",
            header: "VAT",
            kind: "money",
            cell: (m) => formatNaira(m.vat, { whole: true }),
          },
          {
            key: "mrr",
            header: "Recurring",
            kind: "money",
            cell: (m) =>
              formatNaira(revenue.mrr_by_month.find((r) => r.month === m.month)?.mrr ?? 0n, {
                whole: true,
              }),
          },
        ]}
      />
      {revenue.sandbox.payments > 0 ? (
        <p className="m-0 text-sm text-fg-muted">
          {revenue.sandbox.payments} sandbox{" "}
          {revenue.sandbox.payments === 1 ? "payment" : "payments"} (
          {formatNaira(revenue.sandbox.total, { whole: true })}, no real money) left out.
        </p>
      ) : null}
    </Section>
  );
}

async function OverviewInner() {
  await requireAdmin("read");
  const [overview, customers, activation, chatFiles] = await Promise.all([
    loadAdminOverview(),
    loadAtRiskCustomers(),
    loadActivationFunnel(),
    loadChatFilesHealth(),
  ]);
  const s = overview.statuses;
  const months = [...overview.signups_by_month].reverse();
  const maxSignups = Math.max(0, ...overview.signups_by_month.map((m) => m.count));
  const maxLost = Math.max(0, ...overview.lost_by_month.map((m) => m.count));
  const maxWeek = Math.max(0, ...overview.signups_by_week.map((w) => w.count));
  const liraMax = Math.max(
    0,
    ...overview.lira_by_month.map((m) => m.manager + m.supervisor + m.worker),
  );
  return (
    <>
      <PageHeader
        title="Overview"
        description={`${s.total} customer ${s.total === 1 ? "company" : "companies"}. Counts only, no personal data.`}
      />
      {chatFiles && databaseNearlyFull(chatFiles) ? <DatabaseAlert c={chatFiles} link /> : null}
      {chatFiles && chatFilesNearlyFull(chatFiles) ? <ChatFilesAlert c={chatFiles} link /> : null}
      {chatFiles && chatSignalsNearlyOut(chatFiles) ? (
        <ChatSignalsAlert c={chatFiles} link />
      ) : null}
      <div
        className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,150px),1fr))] gap-3"
        data-testid="admin-status-tiles"
      >
        <KpiTile label="Paying" value={String(s.active)} href="/admin/customers?status=active" />
        <KpiTile label="Trial" value={String(s.trialing)} href="/admin/customers?status=trialing" />
        <KpiTile
          label="Trial ending in 7 days"
          value={String(s.trial_ending_7)}
          href="/admin/customers?status=trial_ending"
        />
        <KpiTile
          label="Payment due or in grace"
          value={String(s.past_due + s.grace)}
          href="/admin/customers?status=grace"
        />
        <KpiTile
          label="Read-only"
          value={String(s.read_only)}
          href="/admin/customers?status=read_only"
        />
        <KpiTile label="Closing" value={String(s.closing)} href="/admin/customers?status=closing" />
        <KpiTile
          label="Suspended"
          value={String(s.suspended)}
          href="/admin/customers?status=suspended"
        />
        <KpiTile label="Banned" value={String(s.banned)} href="/admin/customers?status=banned" />
        <KpiTile
          label="Payments to review"
          value={String(overview.payments_to_review)}
          note="Paid but gave no value: refund or apply by hand"
          href="/admin/payments"
        />
      </div>

      <AtRiskList rows={customers.rows} truncated={customers.truncated} />

      <Section
        title="Sign-ups and customers lost"
        description="By month, Lagos time. Lost counts accounts closed and not reopened, with the owner's reason."
        testId="admin-signups"
      >
        <DataTable
          caption="Sign-ups and customers lost by month"
          rows={months}
          getRowId={(m) => m.month}
          columns={[
            { key: "month", header: "Month", cell: (m) => adminMonthLabel(m.month) },
            {
              key: "signups",
              header: "Sign-ups",
              cell: (m) => (
                <Bar percent={barPercent(m.count, maxSignups)} label={String(m.count)} />
              ),
            },
            {
              key: "lost",
              header: "Lost",
              cell: (m) => {
                const n = overview.lost_by_month.find((l) => l.month === m.month)?.count ?? 0;
                return <Bar percent={barPercent(n, maxLost)} label={String(n)} />;
              },
            },
            {
              key: "reasons",
              header: "Why they left",
              cell: (m) => {
                const lost = overview.lost_by_month.find((l) => l.month === m.month);
                const entries = Object.entries(lost?.reasons ?? {}).sort((a, b) => b[1] - a[1]);
                return entries.length === 0
                  ? "None"
                  : entries.map(([code, n]) => `${closureReasonLabel(code)} ${n}`).join(", ");
              },
            },
          ]}
        />
        <DataTable
          caption="Sign-ups by week"
          rows={[...overview.signups_by_week].reverse()}
          getRowId={(w) => w.week}
          maxHeight="20rem"
          columns={[
            { key: "week", header: "Week from", cell: (w) => adminWeekLabel(w.week) },
            {
              key: "count",
              header: "Sign-ups",
              cell: (w) => <Bar percent={barPercent(w.count, maxWeek)} label={String(w.count)} />,
            },
          ]}
        />
      </Section>

      {activation ? (
        <ActivationFunnel cohorts={activation.cohorts} />
      ) : (
        <p className="m-0 text-sm text-fg-muted" data-testid="admin-activation-unavailable">
          First days unavailable.
        </p>
      )}

      <Section
        title="Lira questions"
        description="Questions asked each month, by who asked. Counts only, never the questions."
        testId="admin-lira"
      >
        <DataTable
          caption="Lira questions by month"
          rows={[...overview.lira_by_month].reverse()}
          getRowId={(m) => m.month}
          columns={[
            { key: "month", header: "Month", cell: (m) => adminMonthLabel(m.month) },
            { key: "manager", header: "Managers", kind: "number", cell: (m) => m.manager },
            { key: "supervisor", header: "Supervisors", kind: "number", cell: (m) => m.supervisor },
            { key: "worker", header: "Workers", kind: "number", cell: (m) => m.worker },
            {
              key: "total",
              header: "All",
              cell: (m) => {
                const total = m.manager + m.supervisor + m.worker;
                return <Bar percent={barPercent(total, liraMax)} label={String(total)} />;
              },
            },
          ]}
        />
      </Section>

      {overview.revenue ? <RevenueSection revenue={overview.revenue} /> : null}
    </>
  );
}

export default function AdminOverviewPage() {
  return (
    <Suspense fallback={<div aria-hidden className="h-48 rounded-xl bg-surface" />}>
      <OverviewInner />
    </Suspense>
  );
}
