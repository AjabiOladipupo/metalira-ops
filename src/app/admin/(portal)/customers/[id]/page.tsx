import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { DataTable } from "@/components/data-table";
import { KpiTile } from "@/components/kpi-tile";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import {
  COMPANY_LABELS,
  companyLabelName,
  PLATFORM_MODULES,
  type PlatformModule,
} from "@/lib/admin/modules";
import { formatBytes } from "@/lib/data-export";
import { ADMIN_REFUSALS } from "@/lib/admin/refusals";
import { adminCan, type AdminRole } from "@/lib/admin/roles";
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
import { FEATURE_LABELS } from "@/lib/admin/features";
import { loadCompanyActivation } from "@/server/admin/activation";
import { loadCustomer, type AdminCustomer } from "@/server/admin/customers";
import { ADMIN_PATHS } from "@/server/admin/paths";
import { loadFeatureKills } from "@/server/admin/platform";
import { requireAdmin } from "@/server/admin/session";

import { CompanyActivation } from "../../_components/activation";
import { FeatureSwitch } from "../../_components/platform-forms";
import { ProblemsPanel } from "../../support/problems-panel";
import {
  BanRequestActions,
  CreditNoteForm,
  DiscountForm,
  ExtendTrialForm,
  HoldActions,
  LabelActions,
  ModuleActions,
  NoteForm,
  OwnerInviteForm,
  ReviewPaymentForm,
  SetPlanForm,
} from "./customer-actions";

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

const CREATED: Record<string, string> = {
  sent: "Company set up. The owner invite is emailed and works for 7 days.",
  skipped: "Company set up, but email isn't set up here: the owner invite wasn't sent.",
  failed: "Company set up, but the owner invite email didn't go. Send it again below.",
};

function CustomerView({
  c,
  role,
  created,
}: {
  c: AdminCustomer;
  role: AdminRole;
  created: string | null;
}) {
  const s = c.subscription;
  const closing = c.closure !== null;
  return (
    <>
      <PageHeader
        back={BACK}
        title={c.name}
        description={`${BUSINESS_TYPE_LABELS[c.business_type] ?? c.business_type} company since ${formatDateTime(c.created_at).split(",")[0]}. Company details and counts only.`}
      />
      {created && CREATED[created] ? (
        <p role="status" className="m-0 rounded-lg border border-line bg-surface px-3 py-2 text-sm">
          {CREATED[created]}
        </p>
      ) : null}
      {c.hold || c.is_test || c.labels.length > 0 ? (
        <div className="flex flex-wrap gap-2" data-testid="admin-customer-badges">
          {c.hold ? (
            <Status tone="action">{c.hold.kind === "ban" ? "Banned" : "Suspended"}</Status>
          ) : null}
          {c.labels.map((l) => (
            <Status key={l.id} tone="pending">
              {companyLabelName(l.kind, l.text)}
            </Status>
          ))}
        </div>
      ) : null}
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
                PLATFORM_MODULES.map(
                  (m) =>
                    `${m.name} ${c.modules_locked.includes(m.id) ? "removed" : c.modules[m.id] ? "on" : "off"}`,
                ).join(", "),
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
              [
                "Staff documents",
                c.counts.staff_documents === 0
                  ? "None"
                  : `${c.counts.staff_documents} files, ${formatBytes(c.counts.staff_document_bytes)}`,
              ],
              [
                "Job offers emailed",
                `${c.counts.job_offers_7} in 7 days, ${c.counts.job_offers_30} in 30`,
              ],
              ["Payroll runs", counted(c.payroll_runs, PAYROLL_RUN_STATUS_LABELS)],
              ["Client invoices", counted(c.client_invoices, CLIENT_INVOICE_LABELS)],
            ]}
          />
        </Card>
      </div>
      <Suspense fallback={<div aria-hidden className="h-24 rounded-xl bg-surface" />}>
        <CompanyActivationBlock organisationId={c.organisation_id} />
      </Suspense>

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
      <CustomerActions c={c} role={role} />
    </>
  );
}

/** Slice AP.3: what the admin may do here, by capability (the database checks again). */
function CustomerActions({ c, role }: { c: AdminCustomer; role: AdminRole }) {
  const id = c.organisation_id;
  const s = c.subscription;
  const banned = c.hold?.kind === "ban";
  const creditable = c.subscription_invoices
    .filter((i) => !i.credited)
    .map((i) => ({
      number: i.number,
      label: `${i.number}, ${formatDate(i.issue_date)}${i.paid_on ? ", paid" : ""}${
        i.total_kobo !== null ? `, ${formatNaira(i.total_kobo)}` : ""
      }`,
    }));
  const modules = c.modules as Record<PlatformModule, boolean>;
  return (
    <div className="flex flex-col gap-4" data-testid="admin-customer-actions">
      <h2 className="m-0 type-h2">Actions</h2>
      <p className="m-0 text-sm text-fg-muted">
        Each action is written to the platform log and to the company&apos;s own audit log as
        &quot;Metalira support&quot;.
      </p>

      {c.provisioned && c.owner_invite && c.owners.length === 0 ? (
        <Card title="Owner invite">
          <p className="m-0 text-sm">
            Sent to {c.owner_invite.email}
            {c.owner_invite.issued
              ? `, works until ${formatDateTime(c.owner_invite.expires_at)}`
              : ", not sent yet"}
            {c.owner_invite.live ? "" : " (expired)"}.
          </p>
          {adminCan(role, "provision") ? <OwnerInviteForm organisationId={id} /> : null}
        </Card>
      ) : null}

      <Card title="Suspend or ban">
        {c.hold ? (
          <p className="m-0 text-sm" data-testid="admin-customer-hold">
            {c.hold.kind === "ban" ? "Banned" : "Suspended"} since{" "}
            {formatDateTime(c.hold.placed_at)}
            {c.hold.placed_by_email ? ` by ${c.hold.placed_by_email}` : ""}. Reason: {c.hold.reason}
          </p>
        ) : (
          <p className="m-0 text-sm text-fg-muted">Not suspended or banned.</p>
        )}
        {c.ban_request ? (
          <div
            className="flex flex-col gap-2 rounded-lg border border-line p-3"
            data-testid="admin-ban-request"
          >
            <p className="m-0 text-sm">
              A ban asked for by {c.ban_request.requested_by_email ?? "an admin"} on{" "}
              {formatDateTime(c.ban_request.requested_at)} is waiting for a second admin (until{" "}
              {formatDateTime(c.ban_request.expires_at)}). Reason: {c.ban_request.reason}
            </p>
            <BanRequestActions
              requestId={c.ban_request.id}
              mine={c.ban_request.mine}
              canConfirm={c.ban_request.can_confirm}
            />
          </div>
        ) : null}
        {adminCan(role, "suspend") && !c.ban_request ? (
          <HoldActions organisationId={id} name={c.name} hold={c.hold?.kind ?? null} />
        ) : null}
      </Card>

      {adminCan(role, "modules") && !banned ? (
        <Card title="Modules">
          <ModuleActions organisationId={id} modules={modules} locked={c.modules_locked} />
        </Card>
      ) : null}

      <Card title="Features">
        <Suspense fallback={<div aria-hidden className="h-16 rounded-lg bg-surface" />}>
          <CompanyFeatures
            organisationId={id}
            name={c.name}
            canSwitch={adminCan(role, "features")}
          />
        </Suspense>
      </Card>

      {s && !banned && (adminCan(role, "extend") || adminCan(role, "billing")) ? (
        <Card title="Subscription">
          <div className="flex flex-col gap-6">
            {adminCan(role, "extend") && s.period_start === null && !closing(c) ? (
              <section className="flex flex-col gap-2">
                <h3 className="m-0 text-base font-semibold">Extend the trial</h3>
                <ExtendTrialForm organisationId={id} />
              </section>
            ) : null}
            {adminCan(role, "billing") ? (
              <>
                <section className="flex flex-col gap-2">
                  <h3 className="m-0 text-base font-semibold">Change plan</h3>
                  <SetPlanForm organisationId={id} />
                </section>
                <section className="flex flex-col gap-2">
                  <h3 className="m-0 text-base font-semibold">Discount</h3>
                  <DiscountForm organisationId={id} />
                </section>
                <section className="flex flex-col gap-2">
                  <h3 className="m-0 text-base font-semibold">Credit note</h3>
                  <CreditNoteForm organisationId={id} invoices={creditable} />
                </section>
              </>
            ) : null}
          </div>
        </Card>
      ) : null}

      {c.payments_to_review && c.payments_to_review.length > 0 ? (
        <Card title="Payments to review">
          <ul className="m-0 flex list-none flex-col gap-4 p-0">
            {c.payments_to_review.map((p) => (
              <li key={p.id} className="flex flex-col gap-2">
                <span className="text-sm">
                  {p.transaction_reference}:{" "}
                  {p.amount_kobo !== null ? formatNaira(p.amount_kobo) : "amount unknown"}
                  {p.invoice_number ? ` for ${p.invoice_number}` : ""},{" "}
                  {formatDateTime(p.recorded_at)}
                </span>
                <ReviewPaymentForm paymentId={p.id} />
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Card title="Labels">
        {adminCan(role, "support") || adminCan(role, "billing") ? (
          <LabelActions
            organisationId={id}
            labels={c.labels.map((l) => ({
              id: l.id,
              kind: l.kind,
              name: companyLabelName(l.kind, l.text),
            }))}
            kinds={COMPANY_LABELS.filter((k) =>
              adminCan(role, k === "test" ? "billing" : "support"),
            )}
          />
        ) : (
          <p className="m-0 text-sm">
            {c.labels.length === 0
              ? "No labels."
              : c.labels.map((l) => companyLabelName(l.kind, l.text)).join(", ")}
          </p>
        )}
      </Card>

      {adminCan(role, "support") ? (
        <Card title="Support desk">
          <p className="m-0 text-sm text-fg-muted">
            Find a person in this company by email or staff ID, and fix sign-in problems.
          </p>
          <Link
            href={`${ADMIN_PATHS.support}?org=${id}`}
            className="text-sm font-semibold"
            data-testid="admin-customer-support-link"
          >
            Open the support desk
          </Link>
          <Suspense fallback={<div aria-hidden className="h-24 rounded-lg bg-surface" />}>
            <ProblemsPanel organisationId={id} />
          </Suspense>
        </Card>
      ) : null}

      <Card title="Notes">
        {c.notes.length === 0 ? (
          <p className="m-0 text-sm text-fg-muted">No notes yet.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-3 p-0" data-testid="admin-customer-notes">
            {c.notes.map((n) => (
              <li
                key={n.id}
                className="flex flex-col gap-0.5 border-b border-line pb-3 last:border-0"
              >
                <span className="text-sm whitespace-pre-wrap">{n.body}</span>
                <span className="text-xs text-fg-muted">
                  {n.author_email ?? "An admin"}, {formatDateTime(n.at)}
                </span>
              </li>
            ))}
          </ul>
        )}
        {adminCan(role, "support") ? <NoteForm organisationId={id} /> : null}
      </Card>
    </div>
  );
}

/**
 * Slice AP.4: each feature's off-switch for this company (owner admins switch; the rest read).
 * A feature paused for every company shows here too, switched on the System page.
 */
async function CompanyFeatures({
  organisationId,
  name,
  canSwitch,
}: {
  organisationId: string;
  name: string;
  canSwitch: boolean;
}) {
  const states = await loadFeatureKills(organisationId);
  return (
    <ul className="m-0 flex list-none flex-col gap-4 p-0" data-testid="admin-customer-features">
      {states.map((f) => (
        <li key={f.feature} className="flex flex-col gap-2">
          <span className="text-sm font-semibold">
            {FEATURE_LABELS[f.feature]}:{" "}
            {f.paused
              ? "paused by Metalira support"
              : f.pausedForAll
                ? "paused for every company (System page)"
                : "on"}
          </span>
          {f.paused && f.setAt ? (
            <span className="text-xs text-fg-muted">
              Since {formatDateTime(f.setAt)}
              {f.setByEmail ? ` by ${f.setByEmail}` : ""}. Reason: {f.reason}
            </span>
          ) : null}
          {canSwitch ? (
            <FeatureSwitch
              organisationId={organisationId}
              feature={f.feature}
              paused={f.paused}
              scopeName={name}
            />
          ) : null}
        </li>
      ))}
    </ul>
  );
}

async function CompanyActivationBlock({ organisationId }: { organisationId: string }) {
  const input = await loadCompanyActivation(organisationId);
  return input ? <CompanyActivation input={input} /> : null;
}

function closing(c: AdminCustomer): boolean {
  return c.closure !== null;
}

async function CustomerInner({
  params,
  searchParams,
}: {
  params: PageProps<"/admin/customers/[id]">["params"];
  searchParams: PageProps<"/admin/customers/[id]">["searchParams"];
}) {
  const admin = await requireAdmin("read");
  const created = (await searchParams).created;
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
  return (
    <CustomerView
      c={result.customer}
      role={admin.role}
      created={typeof created === "string" ? created : null}
    />
  );
}

export default function AdminCustomerPage({
  params,
  searchParams,
}: PageProps<"/admin/customers/[id]">) {
  return (
    <Suspense fallback={<div aria-hidden className="h-48 rounded-xl bg-surface" />}>
      <CustomerInner params={params} searchParams={searchParams} />
    </Suspense>
  );
}
