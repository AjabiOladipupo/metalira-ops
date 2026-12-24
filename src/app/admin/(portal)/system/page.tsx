import type { Metadata } from "next";
import { Suspense } from "react";

import { DataTable } from "@/components/data-table";
import { KpiTile } from "@/components/kpi-tile";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { FEATURE_EFFECTS, FEATURE_LABELS } from "@/lib/admin/features";
import { JOB_LABELS, type JobName } from "@/lib/admin/jobs";
import { adminCan } from "@/lib/admin/roles";
import { fileSize } from "@/lib/chat-files";
import { formatDate, formatDateTime } from "@/lib/dates";
import {
  chatFilesNearlyFull,
  chatSignalsNearlyOut,
  databaseNearlyFull,
  loadFeatureKills,
  loadMaintenanceHistory,
  loadChatGroupsHealth,
  loadSystemHealth,
  type JobHealth,
  type SystemHealth,
} from "@/server/admin/platform";
import { requireAdmin } from "@/server/admin/session";

import { ChatFilesAlert, ChatSignalsAlert, DatabaseAlert } from "../_components/chat-files-alert";
import { FeatureSwitch, MaintenanceForm } from "../_components/platform-forms";

export const metadata: Metadata = { title: "System" };

const n = (value: number) => value.toLocaleString("en-NG");

/** A job's last run is late after 26 hours (each runs once a day). */
const LATE_MS = 26 * 60 * 60 * 1000;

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

function jobState(
  j: JobHealth,
  now: number,
): { tone: "done" | "pending" | "action"; text: string } {
  if (!j.last) return { tone: "pending", text: "No run recorded yet" };
  if (!j.last.finished_at) {
    return Date.parse(j.last.started_at) < now - 15 * 60 * 1000
      ? { tone: "action", text: "Started, never finished" }
      : { tone: "pending", text: "Running" };
  }
  if (!j.last.ok) return { tone: "action", text: `Failed (${j.last.http_status ?? "error"})` };
  if (Date.parse(j.last.started_at) < now - LATE_MS) return { tone: "action", text: "Late" };
  return { tone: "done", text: "OK" };
}

function summaryText(summary: Record<string, number | boolean> | null): string {
  if (!summary) return "";
  const parts = Object.entries(summary)
    .filter(([, v]) => typeof v === "number" && v !== 0)
    .slice(0, 6)
    .map(([k, v]) => `${k} ${n(v as number)}`);
  return parts.join(", ");
}

const OUTCOME_LABELS: Record<string, string> = {
  paid: "Paid",
  unknown_reference: "Unknown reference",
  not_paid: "Not paid",
  needs_review: "Needs review",
  mismatch: "Amount or currency mismatch",
  already_paid: "Already paid",
};

function Jobs({ h }: { h: SystemHealth }) {
  const now = Date.parse(h.now);
  return (
    <Section
      title="Daily jobs"
      description="Each job's last run, from the job's own record. A job runs once a day; late means no run in 26 hours."
      testId="admin-system-jobs"
    >
      <DataTable
        caption="Daily jobs"
        rows={h.jobs}
        getRowId={(j) => j.job}
        empty="No jobs."
        columns={[
          {
            key: "job",
            header: "Job",
            cell: (j) => (
              <div className="flex flex-col">
                <span>{JOB_LABELS[j.job as JobName] ?? j.job}</span>
                <span className="text-xs text-fg-muted">{j.job}</span>
              </div>
            ),
          },
          {
            key: "state",
            header: "Last run",
            cell: (j) => {
              const s = jobState(j, now);
              return (
                <div className="flex flex-col">
                  <Status tone={s.tone}>{s.text}</Status>
                  {j.last ? (
                    <span className="text-xs text-fg-muted">
                      {formatDateTime(j.last.started_at)}
                    </span>
                  ) : null}
                </div>
              );
            },
          },
          {
            key: "ok",
            header: "Last OK",
            cell: (j) => (j.last_ok_at ? formatDateTime(j.last_ok_at) : "Never"),
          },
          {
            key: "fails",
            header: "Failed, 7 days",
            kind: "number",
            cell: (j) => `${n(j.failed_7 + j.unfinished_7)} of ${n(j.runs_7)}`,
          },
          { key: "summary", header: "Counts", cell: (j) => summaryText(j.last?.summary ?? null) },
        ]}
      />
    </Section>
  );
}

function Emails({ h }: { h: SystemHealth }) {
  const failed = h.emails.client
    .filter(
      (r) => r.status === "failed" || r.status === "refused_cap" || r.status === "not_configured",
    )
    .reduce((s, r) => s + r.count, 0);
  return (
    <Section
      title="Emails, 7 days"
      description="Counts only, never an address. Client emails record their outcome; the others count what was sent."
      testId="admin-system-emails"
    >
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-3">
        <KpiTile label="Client emails not sent" value={n(failed)} variant="outline" />
        <KpiTile label="Manager emails" value={n(h.emails.manager_emails)} variant="filled" />
        <KpiTile
          label="Subscription notices"
          value={n(h.emails.subscription_notices)}
          variant="filled"
        />
        <KpiTile label="Team invites" value={n(h.emails.team_invites)} variant="filled" />
        <KpiTile label="Sign-in links" value={n(h.emails.sign_in_links)} variant="filled" />
        <KpiTile label="Closure notices" value={n(h.emails.closure_notices)} variant="filled" />
      </div>
      <DataTable
        caption="Client emails by kind and outcome"
        rows={h.emails.client}
        getRowId={(r) => `${r.kind}:${r.status}`}
        empty="No client emails in 7 days."
        columns={[
          { key: "kind", header: "Kind", cell: (r) => r.kind.replace(/_/g, " ") },
          { key: "status", header: "Outcome", cell: (r) => r.status.replace(/_/g, " ") },
          { key: "count", header: "Emails", kind: "number", cell: (r) => n(r.count) },
        ]}
      />
    </Section>
  );
}

function Payments({ h }: { h: SystemHealth }) {
  const problems = Object.entries(h.webhooks.outcomes).filter(([k]) => k !== "paid");
  return (
    <Section
      title="Subscription payments, 7 days"
      description="Payment notices from the provider by outcome, and payments waiting for review."
      testId="admin-system-payments"
    >
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-3">
        <KpiTile label="Paid" value={n(h.webhooks.outcomes.paid ?? 0)} variant="filled" />
        <KpiTile
          label="Problems"
          value={n(problems.reduce((s, [, c]) => s + c, 0))}
          note={
            problems.map(([k, c]) => `${OUTCOME_LABELS[k] ?? k} ${n(c)}`).join(", ") || undefined
          }
          variant="outline"
        />
        <KpiTile
          label="Payments to review"
          value={n(h.webhooks.payments_to_review)}
          href="/admin/payments"
          variant="outline"
        />
      </div>
    </Section>
  );
}

function Lira({ h }: { h: SystemHealth }) {
  return (
    <Section
      title="Lira"
      description="Questions and tokens by day (Lagos). The model service's cost isn't recorded here; tokens are what it bills. Companies near their allowance: at 80% or more of this month's questions."
      testId="admin-system-lira"
    >
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-3">
        <KpiTile label="Questions this month" value={n(h.lira.month_questions)} variant="filled" />
        <KpiTile
          label="Tokens this month"
          value={n(h.lira.month_input_tokens + h.lira.month_output_tokens)}
          note={`${n(h.lira.month_input_tokens)} in, ${n(h.lira.month_output_tokens)} out`}
          variant="filled"
        />
        <KpiTile
          label="Companies near their allowance"
          value={n(h.lira.companies_near_allowance)}
          variant="outline"
        />
      </div>
      <DataTable
        caption="Lira by day, last 14 days"
        rows={h.lira.days}
        getRowId={(d) => d.day}
        empty="No questions in 14 days."
        columns={[
          { key: "day", header: "Day", cell: (d) => formatDate(d.day) },
          { key: "m", header: "Managers", kind: "number", cell: (d) => n(d.manager) },
          { key: "s", header: "Supervisors", kind: "number", cell: (d) => n(d.supervisor) },
          { key: "w", header: "Workers", kind: "number", cell: (d) => n(d.worker) },
          { key: "f", header: "Failed", kind: "number", cell: (d) => n(d.failed) },
          {
            key: "t",
            header: "Tokens",
            kind: "number",
            cell: (d) => n(d.input_tokens + d.output_tokens),
          },
        ]}
      />
    </Section>
  );
}

function DataAndClosures({ h }: { h: SystemHealth }) {
  return (
    <Section
      title="Data requests and closures"
      description="Workers' requests for a copy of their data, and companies closing (deleted 12 months after closing). Company names only."
      testId="admin-system-closures"
    >
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-3">
        <KpiTile
          label="Data requests waiting"
          value={n(h.data_requests.open)}
          note={
            h.data_requests.oldest_open_at
              ? `Oldest ${formatDate(h.data_requests.oldest_open_at.slice(0, 10))}, ${n(h.data_requests.open_over_30_days)} over 30 days`
              : undefined
          }
          variant="outline"
        />
        <KpiTile label="Companies closing" value={n(h.closures.closing)} variant="filled" />
        <KpiTile label="Deletions due" value={n(h.closures.deletions_due)} variant="outline" />
        <KpiTile label="Deleted, 30 days" value={n(h.closures.deleted_30_days)} variant="filled" />
      </div>
      <DataTable
        caption="Companies closing"
        rows={h.closures.companies}
        getRowId={(c) => `${c.name}:${c.closed_on}`}
        empty="No company is closing."
        columns={[
          {
            key: "name",
            header: "Company",
            cell: (c) => `${c.name}${c.banned ? " (banned)" : ""}`,
          },
          { key: "closed", header: "Closed", cell: (c) => formatDate(c.closed_on) },
          { key: "due", header: "Deletion due", cell: (c) => formatDate(c.deletion_due_on) },
        ]}
      />
    </Section>
  );
}

/** Slice 2.3: a fault never stops somebody being added or ended, so it is counted here instead. */
function Checklists({ h }: { h: SystemHealth }) {
  const c = h.checklists;
  if (!c) return null;
  return (
    <Section
      title="Joiner and leaver checklists"
      description="Lists the app couldn't start when somebody was added or left. Nobody's record or pay is held up by one, and the 05:40 job tries again."
      testId="admin-system-checklists"
    >
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-3">
        <KpiTile
          label="Still to put right"
          value={n(c.waiting)}
          note="Tried again each morning"
          variant={c.waiting > 0 ? "filled" : "outline"}
        />
        <KpiTile
          label="Put right in 7 days"
          value={n(c.repaired_7)}
          note="Started late by the morning job"
          variant="outline"
        />
        <KpiTile
          label="Managers not told"
          value={n(c.untold)}
          note="Lists over a day old whose email hasn't gone"
          variant={c.untold > 0 ? "filled" : "outline"}
        />
      </div>
    </Section>
  );
}

/** Slice 14.4a: every customer shares one file store, and chat stops first when it fills. */
function ChatFiles({ h }: { h: SystemHealth }) {
  const c = h.chat_files;
  if (!c) return null;
  const full = chatFilesNearlyFull(c);
  return (
    <Section
      title="Chat files"
      description="Photos, documents and voice notes in team chat, and every file the app stores. When either limit is reached, new chat files are refused and messages still work. The limits are one line of SQL (docs/OPERATIONS.md)."
      testId="admin-system-chat-files"
    >
      {databaseNearlyFull(c) ? <DatabaseAlert c={c} /> : null}
      {full ? <ChatFilesAlert c={c} /> : null}
      {chatSignalsNearlyOut(c) ? <ChatSignalsAlert c={c} /> : null}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-3">
        <KpiTile
          label="Chat files"
          value={fileSize(c.bytes)}
          note={`of ${fileSize(c.most_bytes)}, ${n(c.files)} files, ${fileSize(c.removed_bytes)} removed and kept 7 days`}
          variant={full ? "filled" : "outline"}
        />
        <KpiTile
          label="All files of the app"
          value={fileSize(c.all_bytes)}
          note={`Chat stops at ${fileSize(c.all_stop_bytes)}`}
          variant={full ? "filled" : "outline"}
        />
        <KpiTile
          label="Companies nearly full"
          value={n(c.companies_near)}
          note={`Over 80% of ${fileSize(c.company_most_bytes)} each, ${fileSize(c.trial_most_bytes)} in a trial. All trials together: ${fileSize(c.trials_bytes)} of ${fileSize(c.trials_most_bytes)}`}
          variant="outline"
        />
        <KpiTile
          label="Database"
          value={fileSize(c.database_bytes)}
          note={`of ${fileSize(c.database_most_bytes)}, everything the app keeps but files`}
          variant={databaseNearlyFull(c) ? "filled" : "outline"}
        />
        <KpiTile
          label="Live chat signals today"
          value={n(c.signals_today)}
          note={`of ${n(c.signals_most)}. The busiest company: ${n(c.signals_company_today)} of ${n(c.signals_company_most)}`}
          variant={chatSignalsNearlyOut(c) ? "filled" : "outline"}
        />
      </div>
    </Section>
  );
}

async function Maintenance({ h, canSwitch }: { h: SystemHealth; canSwitch: boolean }) {
  const history = await loadMaintenanceHistory();
  return (
    <Section
      title="Maintenance page"
      description="While on, the customer app, the worker app and sign-in show “We're updating Metalira Ops”. The admin portal, the jobs, the payment notices, legal and marketing pages stay up."
      testId="admin-system-maintenance"
    >
      <p className="m-0 text-sm" data-testid="admin-maintenance-state">
        {h.maintenance.active
          ? `On${h.maintenance.ends_at ? ` until ${formatDateTime(h.maintenance.ends_at)}` : ""}: ${h.maintenance.message ?? ""}`
          : "Off."}
      </p>
      {canSwitch ? <MaintenanceForm active={h.maintenance.active} /> : null}
      {history.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-xs text-fg-muted">
          {history.map((c) => (
            <li key={c.setAt}>
              {formatDateTime(c.setAt)}: {c.active ? "on" : "off"}
              {c.setByEmail ? ` by ${c.setByEmail}` : ""}
            </li>
          ))}
        </ul>
      ) : null}
    </Section>
  );
}

async function GlobalFeatures({ canSwitch }: { canSwitch: boolean }) {
  const states = await loadFeatureKills(null);
  return (
    <Section
      title="Features paused for every company"
      description="Pause one feature for every company at once. To pause it for one company, use that company's page. Payroll and a company's own data export are never paused."
      testId="admin-system-features"
    >
      <ul className="m-0 flex list-none flex-col gap-4 p-0">
        {states.map((s) => (
          <li key={s.feature} className="flex flex-col gap-2 rounded-xl border border-line p-4">
            <span className="text-[15px] font-semibold">
              {FEATURE_LABELS[s.feature]}: {s.paused ? "paused for every company" : "on"}
            </span>
            <span className="text-sm text-fg-muted">{FEATURE_EFFECTS[s.feature]}</span>
            {s.paused && s.setAt ? (
              <span className="text-xs text-fg-muted">
                Since {formatDateTime(s.setAt)}
                {s.setByEmail ? ` by ${s.setByEmail}` : ""}. Reason: {s.reason}
              </span>
            ) : null}
            {canSwitch ? (
              <FeatureSwitch feature={s.feature} paused={s.paused} scopeName="every company" />
            ) : null}
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** Slice 14.3. The job runs each minute, so anything waiting for long, or failing, shows here. */
async function ChatGroups() {
  const h = await loadChatGroupsHealth();
  return (
    <Section
      title="Team chat groups"
      description="Companies whose chat groups are waiting to be brought up to date (a job runs each minute), and those it couldn't do. Those are tried again, up to an hour apart, and never hold up the others."
      testId="admin-system-chat-groups"
    >
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-3">
        <KpiTile
          label="Companies waiting"
          value={n(h.waiting)}
          note={h.oldest_at ? `Oldest since ${formatDateTime(h.oldest_at)}` : undefined}
          variant="filled"
        />
        <KpiTile label="Companies failing" value={n(h.stuck)} variant="outline" />
      </div>
    </Section>
  );
}

async function SystemInner() {
  const admin = await requireAdmin("read");
  const h = await loadSystemHealth();
  return (
    <>
      <PageHeader
        title="System"
        description="Daily jobs, emails, payments, Lira, data requests, closures and chat files. Counts and company names only."
      />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-3">
        <KpiTile
          label="Maintenance page"
          value={h.maintenance.active ? "On" : "Off"}
          variant="outline"
        />
        <KpiTile label="Features paused" value={n(h.features_paused)} variant="outline" />
        <KpiTile
          label="Announcements live"
          value={n(h.announcements_live)}
          href="/admin/announcements"
          variant="filled"
        />
      </div>
      <Jobs h={h} />
      <ChatGroups />
      <Emails h={h} />
      <Payments h={h} />
      <Lira h={h} />
      <DataAndClosures h={h} />
      <ChatFiles h={h} />
      <Checklists h={h} />
      <Maintenance h={h} canSwitch={adminCan(admin.role, "maintenance")} />
      <GlobalFeatures canSwitch={adminCan(admin.role, "features")} />
    </>
  );
}

export default function AdminSystemPage() {
  return (
    <Suspense fallback={<div aria-hidden className="h-48 rounded-xl bg-surface" />}>
      <SystemInner />
    </Suspense>
  );
}
