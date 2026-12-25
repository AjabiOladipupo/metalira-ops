import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { hasAnyPack } from "@/lib/access";
import { formatDate, formatDateTime } from "@/lib/dates";
import { MASK } from "@/lib/mask";
import {
  accountState,
  CONTRACTOR_APPROVERS,
  loadContractorData,
  loadContractorsEnabled,
} from "@/server/payroll/contractors";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../../_shell/slots";
import { AccountDecision, AccountForm, ContractorForm } from "../forms";

export const metadata: Metadata = { title: "Contractor" };

const PATH = "/app/payroll/contractors";

async function Contractor({
  params,
}: {
  params: PageProps<"/app/payroll/contractors/[id]">["params"];
}) {
  const { id } = await params;
  const { supabase, organisationId, userId, access } = await peoplePageContext();
  if (!(await loadContractorsEnabled(supabase, organisationId))) notFound();
  const { contractors, accounts } = await loadContractorData(supabase, organisationId);
  const contractor = contractors.find((c) => c.id === id);
  if (!contractor) notFound();
  const canApprove = hasAnyPack(access, CONTRACTOR_APPROVERS);
  const state = accountState(accounts.filter((a) => a.contractor_id === id));
  const line = (a: NonNullable<typeof state.current>) =>
    `${a.bank_name} ${MASK}${a.account_number_last4} · ${a.account_name}`;

  return (
    <>
      <h2 className="m-0 text-base font-semibold">{contractor.name}</h2>
      <section className="flex flex-col gap-2">
        <h3 className="m-0 text-sm font-semibold">Bank account</h3>
        <p className="m-0 text-sm">
          {state.current ? line(state.current) : "No account is ready to be paid yet."}
        </p>
        {state.onHold ? (
          <>
            <p className="m-0 text-sm">
              {line(state.onHold)}: approved, used from{" "}
              {formatDateTime(state.onHold.applies_after!)}
            </p>
            {canApprove ? (
              <AccountDecision
                id={state.onHold.id}
                buttons={[{ decision: "cancel", label: "Stop this account" }]}
              />
            ) : null}
          </>
        ) : null}
        {state.pending ? (
          <>
            <p className="m-0 text-sm">
              {line(state.pending)}: waiting for approval, entered{" "}
              {formatDate(state.pending.requested_at)}
            </p>
            <AccountDecision
              id={state.pending.id}
              buttons={
                state.pending.requested_by === userId
                  ? [{ decision: "cancel", label: "Withdraw" }]
                  : canApprove
                    ? [
                        { decision: "approve", label: "Approve account" },
                        { decision: "reject", label: "Reject" },
                      ]
                    : []
              }
            />
          </>
        ) : contractor.archived_at ? null : (
          <details>
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
              {state.current ? "Change the account" : "Add an account"}
            </summary>
            <div className="py-2">
              <AccountForm contractorId={contractor.id} />
            </div>
          </details>
        )}
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="m-0 text-sm font-semibold">Details</h3>
        <ContractorForm contractor={contractor} />
      </section>
    </>
  );
}

export default function Page({ params }: PageProps<"/app/payroll/contractors/[id]">) {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <PageHeader
          back={{ href: PATH, label: "Contractor payments" }}
          eyebrow="Payroll"
          title="Contractor"
        />
        <Suspense fallback={<span aria-hidden className="h-40 w-full rounded bg-surface" />}>
          <Contractor params={params} />
        </Suspense>
      </div>
    </RouteGate>
  );
}
