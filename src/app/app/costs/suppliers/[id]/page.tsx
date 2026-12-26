import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { canSeeArea, hasAnyPack } from "@/lib/access";
import { ACCOUNT_STATE_LABELS } from "@/lib/suppliers/bills";
import {
  CONTRACTOR_APPROVERS,
  CONTRACTOR_PREPARERS,
  loadContractorData,
} from "@/server/payroll/contractors";
import { loadBills, loadSuppliers } from "@/server/revenue/bills";

import { RouteGate } from "../../../_shell/slots";
import { ContractorAccountSection } from "../../../payroll/contractors/account-section";
import { ContractorForm } from "../../../payroll/contractors/forms";
import { billsContext } from "../../bills/context";
import { BillList } from "../../bills/list";

export const metadata: Metadata = { title: "Supplier" };

const PATH = "/app/costs/suppliers";

async function Supplier({ params }: { params: PageProps<"/app/costs/suppliers/[id]">["params"] }) {
  const { id } = await params;
  const { supabase, organisationId, userId, access } = await billsContext();
  const [suppliers, bills] = await Promise.all([
    loadSuppliers(supabase, organisationId),
    loadBills(supabase, organisationId),
  ]);
  const supplier = suppliers.find((s) => s.id === id);
  if (!supplier) notFound();
  // Account details and editing stay with the contractor list's own roles; its rules decide what
  // comes back, so an operations manager sees neither.
  const data = hasAnyPack(access, CONTRACTOR_PREPARERS)
    ? await loadContractorData(supabase, organisationId)
    : null;
  const contractor = data?.contractors.find((c) => c.id === id);
  const theirs = bills.filter((b) => b.supplierId === id);

  return (
    <>
      <h2 className="m-0 text-base font-semibold">{supplier.name}</h2>
      {contractor && data ? (
        <>
          <ContractorAccountSection
            contractor={contractor}
            accounts={data.accounts}
            userId={userId}
            canApprove={hasAnyPack(access, CONTRACTOR_APPROVERS)}
          />
          <section className="flex flex-col gap-2">
            <h3 className="m-0 text-sm font-semibold">Details</h3>
            <ContractorForm contractor={contractor} />
          </section>
        </>
      ) : (
        <p className="m-0 text-sm">
          {ACCOUNT_STATE_LABELS[supplier.accountState]}.{" "}
          {canSeeArea(access, "payroll")
            ? "An owner or Finance keeps the account and the details."
            : "Bank accounts are kept under Payroll, which your role hides, so you can't see or change this one."}
        </p>
      )}
      <section className="flex flex-col gap-2">
        <h3 className="m-0 text-sm font-semibold">Bills</h3>
        {theirs.length === 0 ? (
          <p className="m-0 text-sm">No bills yet.</p>
        ) : (
          <BillList bills={theirs} all={bills} />
        )}
      </section>
    </>
  );
}

export default function Page({ params }: PageProps<"/app/costs/suppliers/[id]">) {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <PageHeader back={{ href: PATH, label: "Suppliers" }} eyebrow="Costs" title="Supplier" />
        <Suspense fallback={<span aria-hidden className="h-40 w-full rounded bg-surface" />}>
          <Supplier params={params} />
        </Suspense>
      </div>
    </RouteGate>
  );
}
