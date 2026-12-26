import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { hasAnyPack } from "@/lib/access";
import {
  CONTRACTOR_APPROVERS,
  loadContractorData,
  loadContractorsEnabled,
} from "@/server/payroll/contractors";
import { loadPurchaseState } from "@/server/business/purchases";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../../_shell/slots";
import { ContractorAccountSection } from "../account-section";
import { ContractorForm } from "../forms";

export const metadata: Metadata = { title: "Contractor" };

const PATH = "/app/payroll/contractors";

async function Contractor({
  params,
}: {
  params: PageProps<"/app/payroll/contractors/[id]">["params"];
}) {
  const { id } = await params;
  const { supabase, organisationId, userId, access } = await peoplePageContext();
  if (!(await loadContractorsEnabled(supabase, organisationId))) {
    // A supplier's account notice can land here while only buying is on (6.3a).
    if ((await loadPurchaseState(supabase, organisationId))?.enabled)
      redirect(`/app/costs/suppliers/${id}`);
    notFound();
  }
  const { contractors, accounts } = await loadContractorData(supabase, organisationId);
  const contractor = contractors.find((c) => c.id === id);
  if (!contractor) notFound();
  const canApprove = hasAnyPack(access, CONTRACTOR_APPROVERS);

  return (
    <>
      <h2 className="m-0 text-base font-semibold">{contractor.name}</h2>
      <ContractorAccountSection
        contractor={contractor}
        accounts={accounts}
        userId={userId}
        canApprove={canApprove}
      />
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
