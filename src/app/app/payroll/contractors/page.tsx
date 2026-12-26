import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { hasAnyPack } from "@/lib/access";
import { PAYMENT_STATUS_LABELS, SERVICE_LABELS, rateText } from "@/lib/contractors";
import { MASK } from "@/lib/mask";
import { formatDate } from "@/lib/dates";
import { formatNaira, toKobo } from "@/lib/money";
import {
  accountState,
  CONTRACTOR_APPROVERS,
  loadApprovalWarnings,
  loadContractorData,
  loadContractorsEnabled,
} from "@/server/payroll/contractors";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../_shell/slots";
import { FileForm } from "./file-form";
import {
  BatchForms,
  BounceForm,
  ContractorForm,
  DownloadForm,
  PaymentDecision,
  PaymentForm,
} from "./forms";

export const metadata: Metadata = { title: "Contractor payments" };

const PATH = "/app/payroll/contractors";
const naira = (kobo: number) => formatNaira(toKobo(kobo));
const CARD = "flex flex-col gap-2 rounded-xl border border-line px-4 py-3";

async function Contractors() {
  const { supabase, organisationId, userId, access, today } = await peoplePageContext();
  if (!(await loadContractorsEnabled(supabase, organisationId))) {
    return (
      <EmptyState
        message="Contractor payments are switched off."
        action={
          <Button asChild variant="outline">
            <Link href="/app/settings/contractors">Open Contractors settings</Link>
          </Button>
        }
        help="contractors"
      />
    );
  }
  const canApprove = hasAnyPack(access, CONTRACTOR_APPROVERS);
  const { contractors, accounts, open, batches, recent, bounces } = await loadContractorData(
    supabase,
    organisationId,
  );
  const warnings = await loadApprovalWarnings(
    supabase,
    organisationId,
    userId,
    canApprove ? open.filter((p) => p.status === "waiting") : [],
  );
  const byContractor = Map.groupBy(accounts, (a) => a.contractor_id);
  const approved = open.filter((p) => p.status === "approved");
  const active = contractors.filter((c) => !c.archived_at);
  const archived = new Set(contractors.filter((c) => c.archived_at).map((c) => c.id));
  /** The bank, last 4 and account name a payment would go to, or the one waiting. */
  const account = (contractorId: string) => {
    const state = accountState(byContractor.get(contractorId) ?? []);
    const a = state.current ?? state.onHold ?? state.pending;
    if (!a) return "No bank account yet";
    const line = `${a.bank_name} ${MASK}${a.account_number_last4} · ${a.account_name}`;
    return a === state.current
      ? line
      : `${line} (${a === state.onHold ? "on 72-hour hold" : "waiting for approval"})`;
  };

  const payment = (p: (typeof open)[number]) => (
    <li key={p.id} className={CARD}>
      <p className="m-0 text-sm font-semibold">
        {naira(p.net_kobo)} to {p.payee_name}
      </p>
      <p className="m-0 text-sm">
        {p.description} · {SERVICE_LABELS[p.service as keyof typeof SERVICE_LABELS]} ·{" "}
        {naira(p.gross_kobo)} before VAT
        {p.vat_kobo > 0 ? `, VAT ${naira(p.vat_kobo)}` : ""} · tax {naira(p.wht_kobo)} (
        {rateText(p.wht_rate_bps)}) · {formatDate(p.paid_on ?? p.pay_on)}
      </p>
      <p className="m-0 text-xs text-fg-muted">
        {bounces.has(p.id)
          ? `Not paid by the bank: ${bounces.get(p.id)}`
          : PAYMENT_STATUS_LABELS[p.status]}
        {p.decision_note ? ` · ${p.decision_note}` : ""}
      </p>
      {p.status === "waiting" || p.status === "approved" ? (
        <p className="m-0 text-sm">To {account(p.contractor_id)}</p>
      ) : null}
      {warnings.get(p.id)?.map((w) => (
        <p key={w} role="alert" className="m-0 text-sm font-medium">
          {w}
        </p>
      ))}
      {p.status === "waiting" || p.status === "approved" ? (
        <PaymentDecision
          id={p.id}
          buttons={[
            ...(p.status === "waiting" && canApprove && p.created_by !== userId
              ? [
                  { decision: "approve", label: "Approve" },
                  { decision: "reject", label: "Reject" },
                ]
              : []),
            { decision: "cancel", label: "Cancel payment" },
          ]}
        />
      ) : null}
      {p.status === "paid" && !bounces.has(p.id) ? (
        <>
          {p.wht_kobo > 0 ? (
            <a
              className="inline-flex min-h-11 items-center text-sm underline"
              href={`${PATH}/certificate/${p.id}`}
            >
              Tax certificate (PDF)
            </a>
          ) : null}
          {canApprove ? <BounceForm paymentId={p.id} /> : null}
        </>
      ) : null}
    </li>
  );

  return (
    <>
      <p className="m-0 text-sm">
        <Link href={`${PATH}/tax`} className="inline-flex min-h-11 items-center underline">
          Withholding tax to send
        </Link>
      </p>

      <section className="flex flex-col gap-3">
        <h2 className="m-0 text-base font-semibold">Payments</h2>
        {open.length === 0 ? <p className="m-0 text-sm">No payments are waiting.</p> : null}
        <ul className="m-0 flex list-none flex-col gap-2 p-0">{open.map(payment)}</ul>
      </section>

      {canApprove && approved.length > 0 ? (
        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-base font-semibold">Make a bank file</h2>
          <FileForm
            rows={approved.map((p) => ({
              id: p.id,
              label: `${naira(p.net_kobo)} · ${p.payee_name} · ${account(p.contractor_id)}`,
              ready:
                !archived.has(p.contractor_id) &&
                Boolean(accountState(byContractor.get(p.contractor_id) ?? []).current),
            }))}
          />
        </section>
      ) : null}

      {batches.length > 0 ? (
        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-base font-semibold">Bank files</h2>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {batches.map((b) => (
              <li key={b.id} className={CARD}>
                <p className="m-0 text-sm font-semibold">
                  {naira(b.total_net_kobo)} · {b.payment_count}{" "}
                  {b.payment_count === 1 ? "payment" : "payments"} · made {formatDate(b.made_at)}
                </p>
                <p className="m-0 text-xs text-fg-muted">
                  {b.status === "paid"
                    ? `Paid ${formatDate(b.paid_on!)}`
                    : b.status === "voided"
                      ? "Voided"
                      : "Upload it to your bank, then mark it paid"}
                </p>
                {canApprove && b.status === "paid" ? <DownloadForm batchId={b.id} paid /> : null}
                {canApprove && b.status === "made" ? (
                  <BatchForms
                    batchId={b.id}
                    downloaded={Boolean(b.first_downloaded_at)}
                    today={today}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {active.length > 0 ? (
        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-base font-semibold">Add a payment</h2>
          <PaymentForm
            key={open.length}
            contractors={active.map((c) => ({ id: c.id, name: c.name }))}
            today={today}
          />
        </section>
      ) : null}

      <section className="flex flex-col gap-3">
        <h2 className="m-0 text-base font-semibold">Contractors</h2>
        {contractors.length === 0 ? (
          <p className="m-0 text-sm">Add the first contractor below.</p>
        ) : null}
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {contractors.map((c) => {
            const state = accountState(byContractor.get(c.id) ?? []);
            return (
              <li key={c.id}>
                <Link
                  href={`${PATH}/${c.id}`}
                  className="inline-flex min-h-11 items-center text-sm"
                >
                  <span className="underline">{c.name}</span>
                  <span className="ml-2 text-fg-muted">
                    {c.archived_at
                      ? "Archived"
                      : state.pending
                        ? "Account waiting for approval"
                        : state.current
                          ? ""
                          : state.onHold
                            ? "Account on 72-hour hold"
                            : "No bank account"}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
            Add a contractor
          </summary>
          <div className="py-2">
            <ContractorForm key={contractors.length} />
          </div>
        </details>
      </section>

      {recent.length > 0 ? (
        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-base font-semibold">Finished</h2>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">{recent.map(payment)}</ul>
        </section>
      ) : null}
    </>
  );
}

/** Contractor payments (slice 3.10). Owner, super admin, HR, Finance with Payroll shown. */
export default function Page() {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <PageHeader
          back={{ href: "/app/payroll", label: "Payroll" }}
          eyebrow="Payroll"
          title="Contractor payments"
          description="Contractors are paid apart from payroll. A second approver checks each account and payment."
        />
        <Suspense fallback={<span aria-hidden className="h-40 w-full rounded bg-surface" />}>
          <Contractors />
        </Suspense>
      </div>
    </RouteGate>
  );
}
