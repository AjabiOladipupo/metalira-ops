import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { ACCOUNT_STATE_LABELS } from "@/lib/suppliers/bills";
import { loadSuppliers } from "@/server/revenue/bills";

import { RouteGate } from "../../_shell/slots";
import { billsContext } from "../bills/context";
import { SupplierAddForm } from "../bills/forms";

export const metadata: Metadata = { title: "Suppliers" };

async function Suppliers() {
  const { supabase, organisationId } = await billsContext();
  const suppliers = await loadSuppliers(supabase, organisationId);
  return (
    <>
      <p className="m-0 text-sm">
        Suppliers and contractors are one list, so each bank account is checked once.
      </p>
      <details open={suppliers.length === 0}>
        <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
          Add a supplier
        </summary>
        <div className="py-2">
          <SupplierAddForm />
        </div>
      </details>
      <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
        {suppliers.map((s) => (
          <li key={s.id}>
            <Link
              href={`/app/costs/suppliers/${s.id}`}
              className="flex min-h-11 flex-wrap items-baseline justify-between gap-x-4 py-2 text-sm"
            >
              <span className="font-medium">
                {s.name}
                {s.archived ? " (archived)" : ""}
              </span>
              <span>
                {ACCOUNT_STATE_LABELS[s.accountState]}
                {s.hasTin ? "" : " · no TIN"}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/costs/suppliers">
      <div className="flex flex-col gap-4">
        <PageHeader
          back={{ href: "/app/costs/bills", label: "Supplier bills" }}
          eyebrow="Costs"
          title="Suppliers"
        />
        <Suspense fallback={<span aria-hidden className="h-40 w-full rounded bg-surface" />}>
          <Suppliers />
        </Suspense>
      </div>
    </RouteGate>
  );
}
