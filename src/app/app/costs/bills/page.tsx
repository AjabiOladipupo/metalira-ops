import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { formatNaira, toKobo } from "@/lib/money";
import { loadBillRequests, loadBills, loadSuppliers } from "@/server/revenue/bills";

import { RouteGate } from "../../_shell/slots";
import { billsContext } from "./context";
import { BillForm } from "./forms";
import { BillList } from "./list";

export const metadata: Metadata = { title: "Supplier bills" };

async function Bills() {
  const { supabase, organisationId } = await billsContext();
  const [bills, suppliers, requests, company] = await Promise.all([
    loadBills(supabase, organisationId),
    loadSuppliers(supabase, organisationId),
    loadBillRequests(supabase, organisationId),
    supabase
      .from("organisations")
      .select("vat_registered, vat_registered_from, bills_need_request")
      .eq("id", organisationId)
      .single(),
  ]);
  if (company.error) throw new Error(`Could not read the company (${company.error.code})`);
  const open = bills.filter((b) => b.status !== "cancelled");
  const finished = bills.filter((b) => b.status === "cancelled");
  const total = open.reduce((sum, b) => sum + b.totalKobo, 0n);
  const choices = suppliers.filter((s) => !s.archived);

  return (
    <>
      <p className="m-0 text-base font-semibold">
        {open.length === 0
          ? "No bills waiting."
          : `${formatNaira(toKobo(total))} on ${open.length} ${open.length === 1 ? "bill" : "bills"}.`}
      </p>
      <Link
        href="/app/costs/bills/upload"
        className="flex min-h-11 w-fit items-center text-sm font-medium underline"
      >
        Upload a list of suppliers to be paid
      </Link>
      <Link
        href="/app/costs/suppliers"
        className="flex min-h-11 w-fit items-center text-sm font-medium underline"
      >
        Suppliers
      </Link>
      <details open={bills.length === 0}>
        <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
          Record a bill
        </summary>
        <div className="py-2">
          {choices.length === 0 ? (
            <p className="m-0 text-sm">
              <Link href="/app/costs/suppliers" className="underline">
                Add a supplier
              </Link>{" "}
              first.
            </p>
          ) : (
            <BillForm
              suppliers={choices}
              requests={requests.map((r) => ({
                id: r.id,
                label: `${r.title}, about ${formatNaira(r.amountKobo)}`,
              }))}
              requestRequired={company.data.bills_need_request}
              vat={{
                vatRegistered: company.data.vat_registered,
                vatRegisteredFrom: company.data.vat_registered_from,
              }}
            />
          )}
        </div>
      </details>
      <BillList bills={open} all={bills} />
      {finished.length > 0 ? (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
            Cancelled ({finished.length})
          </summary>
          <BillList bills={finished} all={bills} />
        </details>
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/costs/bills">
      <div className="flex flex-col gap-4">
        <PageHeader
          back={{ href: "/app/costs", label: "Costs" }}
          eyebrow="Costs"
          title="Supplier bills"
        />
        <Suspense fallback={<span aria-hidden className="h-40 w-full rounded bg-surface" />}>
          <Bills />
        </Suspense>
      </div>
    </RouteGate>
  );
}
