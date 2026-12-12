import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { after } from "next/server";

import { PageHeader } from "@/components/page-header";
import { Status, type StatusTone } from "@/components/status";
import { isOwner } from "@/lib/access";
import {
  BUSINESS_TYPE_LABEL,
  canApproveBankVerification,
  DOCUMENT_KIND_LABEL,
  NAME_RESULT_LABEL,
  SOLO_BLOCKER_LABEL,
  VERIFICATION_STATUS_LABEL,
  verificationDecidable,
  type NameResult,
  type VerificationStatus,
} from "@/lib/bank-verification";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { formatDate, formatDateTime } from "@/lib/dates";
import { createServerSupabase } from "@/lib/supabase/server";
import {
  loadVerifiableAccounts,
  loadVerificationSoloStatus,
  loadVerifications,
  type VerificationView,
} from "@/server/billing/bank-verification";
import { loadBankVerificationRequiredFrom } from "@/server/billing/bank-verification-config";
import { sendVerificationSoloNotices } from "@/server/billing/bank-verification-notices";
import { getPageSession } from "@/server/identity/session";

import { RouteGate } from "../../../_shell/slots";
import {
  VerificationDecision,
  VerificationFileButton,
  VerificationSoloConfirm,
  VerificationSubmitForm,
  VerificationWithdraw,
} from "./_components/verification-forms";

export const metadata: Metadata = { title: "Bank account verification" };

const TONE: Record<VerificationStatus | "none", StatusTone> = {
  none: "action",
  pending: "pending",
  on_hold: "partial",
  verified: "done",
  lapsed: "action",
  rejected: "action",
  withdrawn: "pending",
  cancelled: "action",
};

const DECISION_WORDS: Record<string, string> = {
  approved: "Approved",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
  solo_approved: "Confirmed alone, on hold 7 days",
  cancelled: "Cancelled from the emailed link",
  reverted: "Back to waiting: someone who can approve joined",
};

function NameRow({
  label,
  value,
  result,
}: {
  label: string;
  value: string;
  result: NameResult | null;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="type-label text-fg-muted">{label}</dt>
      <dd className="m-0 text-[15px] break-words">
        {value}
        {result ? (
          <span className="ml-2 inline-block">
            <Status
              tone={result === "match" ? "done" : result === "partial" ? "partial" : "action"}
            >
              {NAME_RESULT_LABEL[result]}
            </Status>
          </span>
        ) : null}
      </dd>
    </div>
  );
}

function VerificationCard({
  v,
  viewerId,
  canApprove,
  solo,
}: {
  v: VerificationView;
  viewerId: string;
  canApprove: boolean;
  solo: string | null;
}) {
  const decidable = verificationDecidable(v.status);
  const own = v.submittedBy === viewerId;
  const lookupLine =
    v.lookupStatus === "checked"
      ? `${v.lookupAccountName ?? ""}${v.lookupTest ? " (test lookup)" : ""}`
      : v.lookupStatus === "not_available"
        ? "Name check not available yet: compare the documents with the account name yourself."
        : "The bank didn't answer the name check: compare the documents with the account name yourself.";
  return (
    <article
      data-testid="verification"
      data-status={v.status}
      className="flex min-w-0 flex-col gap-4 rounded-xl border border-line p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <span className="font-semibold break-words">{v.accountLabel}</span>
        <Status tone={TONE[v.status]}>{VERIFICATION_STATUS_LABEL[v.status]}</Status>
      </div>
      <dl className="m-0 grid grid-cols-[repeat(auto-fill,minmax(min(100%,240px),1fr))] gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-col gap-1">
          <dt className="type-label text-fg-muted">Business</dt>
          <dd className="m-0 text-[15px]">{BUSINESS_TYPE_LABEL[v.businessType]}</dd>
        </div>
        <NameRow label="Name on the documents" value={v.documentName} result={v.documentMatch} />
        <div className="flex min-w-0 flex-col gap-1">
          <dt className="type-label text-fg-muted">Bank&apos;s name for the account</dt>
          <dd className="m-0 text-[15px] break-words" data-testid="verification-lookup">
            {lookupLine}
          </dd>
        </div>
        {v.companyNames.length > 0 ? (
          <NameRow
            label="Company's registered names"
            value={v.companyNames.join(" / ")}
            result={v.companyMatch}
          />
        ) : null}
      </dl>
      <div className="flex flex-col gap-1">
        <span className="type-label text-fg-muted">Documents</span>
        {v.files.length === 0 ? (
          <p className="m-0 text-sm text-fg-muted">
            Only the people who approve, and the person who sent them, open the documents.
          </p>
        ) : null}
        <ul className="m-0 flex list-none flex-col p-0">
          {v.files.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center gap-x-2">
              <VerificationFileButton fileId={f.id} label={f.fileName} />
              <span className="text-xs text-fg-muted">{DOCUMENT_KIND_LABEL[f.kind]}</span>
            </li>
          ))}
        </ul>
      </div>
      {v.note ? (
        <p className="m-0 text-sm break-words">
          <span className="text-fg-muted">Note: </span>
          {v.note}
        </p>
      ) : null}
      <p className="m-0 text-sm text-fg-muted">
        Sent by {v.submittedByName} on {formatDateTime(v.submittedAt)}.
        {v.status === "verified" && v.verifiedAt
          ? ` Verified from ${formatDateTime(v.verifiedAt)}.`
          : ""}
        {v.status === "on_hold" && v.holdEndsAt
          ? ` Counts as verified from ${formatDateTime(v.holdEndsAt)} unless cancelled.`
          : ""}
      </p>
      {v.decisions.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm text-fg-muted">
          {v.decisions.map((d) => (
            <li key={d.id} className="break-words">
              {d.decision === "approved" && d.holdEndsAt
                ? "Approved, on hold 7 days because someone new was involved"
                : (DECISION_WORDS[d.decision] ?? d.decision)}
              {d.byName ? ` by ${d.byName}` : ""} on {formatDateTime(d.at)}
              {d.note ? `: ${d.note}` : "."}
            </li>
          ))}
        </ul>
      ) : null}
      {decidable && canApprove && !own ? (
        <VerificationDecision verificationId={v.id} noteRequired={v.documentMatch === "partial"} />
      ) : null}
      {decidable && own && solo === "open" ? (
        <VerificationSoloConfirm
          verificationId={v.id}
          noteRequired={v.documentMatch === "partial"}
        />
      ) : null}
      {decidable && own && solo !== null && solo !== "open" && solo !== "other_approver" ? (
        <p className="m-0 text-sm text-fg-muted" data-testid="verification-solo-closed">
          {SOLO_BLOCKER_LABEL[solo] ?? "A second person must approve."}
        </p>
      ) : null}
      {decidable && own ? (
        <p className="m-0 text-sm text-fg-muted">
          Waiting for an owner, super admin, ops manager or Finance user other than you.
        </p>
      ) : null}
      {decidable && own ? <VerificationWithdraw verificationId={v.id} /> : null}
    </article>
  );
}

function Section({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-4 border-t border-line pt-6">
      <div className="flex flex-col gap-1">
        <h2 id={id} className="m-0 type-h3">
          {title}
        </h2>
        {description ? <p className="m-0 text-sm text-fg-muted">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

async function VerificationPage() {
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const supabase = await createServerSupabase();
  // A solo hold's email with its cancel link is due as soon as it is confirmed.
  after(() => sendVerificationSoloNotices(organisationId));

  const now = new Date();
  const [accounts, byAccount] = await Promise.all([
    loadVerifiableAccounts(organisationId),
    loadVerifications(supabase, organisationId, now),
  ]);
  const requiredFrom = await loadBankVerificationRequiredFrom(supabase);
  const viewerId = session.user.id;
  const canApprove = canApproveBankVerification(access);
  const anyOwnDecidable = [...byAccount.values()].some(
    (s) => s.latest && s.latest.submittedBy === viewerId && verificationDecidable(s.latest.status),
  );
  const solo =
    anyOwnDecidable && isOwner(access)
      ? await loadVerificationSoloStatus(supabase, organisationId)
      : null;

  const rows = accounts.map((a) => ({ account: a, state: byAccount.get(a.id) ?? null }));
  const canSend = rows.filter(
    (r) =>
      !r.state?.latest || ["rejected", "withdrawn", "cancelled"].includes(r.state.latest.status),
  );
  const earlier = [...byAccount.values()].flatMap((s) =>
    s.history.filter((v) => v.id !== s.latest?.id || !accounts.some((a) => a.id === s.accountId)),
  );

  return (
    <>
      <PageHeader
        back={{ href: "/app/settings/bank-account", label: "Where clients pay" }}
        eyebrow="Settings"
        title="Bank account verification"
        description="Show your business documents so invoices can say the account name was checked."
      />
      <p className="m-0 max-w-2xl text-sm text-fg-muted">
        A registered business shows its CAC documents; a business that isn&apos;t registered shows
        the account holder&apos;s identity document, and the name on it must be the same as the
        account name. We ask the bank for the account&apos;s name and compare it with the documents.
        Then someone other than the sender (an owner, super admin, ops manager or Finance) opens the
        documents, checks them and approves. Metalira staff never see them.
        {requiredFrom
          ? ` Invoices posted from ${formatDate(requiredFrom)} for an account that isn't verified don't show it: they ask clients to contact you for it.`
          : " Until you verify, invoices still show the account, with a line saying Metalira doesn't check bank details."}
      </p>

      <Section id="accounts" title="Your accounts">
        {rows.length === 0 ? (
          <p className="m-0 text-sm text-fg-muted" data-testid="verification-no-account">
            No approved account yet. Add one in Where clients pay first.
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            {rows.map(({ account, state }) =>
              state?.latest ? (
                <VerificationCard
                  key={account.id}
                  v={state.latest}
                  viewerId={viewerId}
                  canApprove={canApprove}
                  solo={solo}
                />
              ) : (
                <article
                  key={account.id}
                  data-testid="verification"
                  data-status="none"
                  className="flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-2 rounded-xl border border-line p-4 sm:p-5"
                >
                  <span className="font-semibold break-words">{account.label}</span>
                  <Status tone="action">{VERIFICATION_STATUS_LABEL.none}</Status>
                </article>
              ),
            )}
          </div>
        )}
      </Section>

      {canSend.length > 0 ? (
        <Section
          id="send"
          title="Send documents"
          description="Clear copies, PDF, PNG or JPEG. Type the name exactly as the documents show it."
        >
          <VerificationSubmitForm
            accounts={canSend.map((r) => ({ id: r.account.id, label: r.account.label }))}
          />
        </Section>
      ) : null}

      {earlier.length > 0 ? (
        <Section id="history" title="History" description="Earlier verifications, newest first.">
          <div className="flex flex-col gap-3">
            {earlier.map((v) => (
              <VerificationCard
                key={v.id}
                v={v}
                viewerId={viewerId}
                canApprove={false}
                solo={null}
              />
            ))}
          </div>
        </Section>
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/settings/bank-account/verification">
      <VerificationPage />
    </RouteGate>
  );
}
