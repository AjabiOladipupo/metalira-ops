import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { formatNaira } from "@/lib/money";
import { loadBillRequests } from "@/server/revenue/bills";

import { RouteGate } from "../../../_shell/slots";
import { billsContext } from "../context";
import { SupplierUpload } from "./upload";

export const metadata: Metadata = { title: "Upload a supplier list" };

async function Upload() {
  const { supabase, organisationId } = await billsContext();
  const [requests, company] = await Promise.all([
    loadBillRequests(supabase, organisationId),
    supabase.from("organisations").select("bills_need_request").eq("id", organisationId).single(),
  ]);
  if (company.error) throw new Error(`Could not read the company (${company.error.code})`);
  return (
    <SupplierUpload
      requests={requests.map((r) => ({
        id: r.id,
        label: `${r.title}, about ${formatNaira(r.amountKobo)}`,
      }))}
      requestRequired={company.data.bills_need_request}
    />
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/costs/bills">
      <div className="flex flex-col gap-4">
        <PageHeader
          back={{ href: "/app/costs/bills", label: "Supplier bills" }}
          eyebrow="Costs"
          title="Upload a supplier list"
        />
        <Suspense fallback={<span aria-hidden className="h-40 w-full rounded bg-surface" />}>
          <Upload />
        </Suspense>
      </div>
    </RouteGate>
  );
}
