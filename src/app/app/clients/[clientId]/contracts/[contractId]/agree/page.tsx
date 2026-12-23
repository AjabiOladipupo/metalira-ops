import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { canSeeArea, hasAnyPack } from "@/lib/access";
import { pricesNeeded } from "@/lib/billing/waiting-rates";
import { loadContract } from "@/server/business/contracts-data";
import { DAY_WRITERS_OFF, loadRatesWaiting } from "@/server/business/rates-waiting";

import { RouteGate } from "../../../../../_shell/slots";
import { clientsPageContext } from "../../../../_components/context";
import { AgreeRatesForm, PayWayForm, type PriceRow } from "../../../../_components/waiting-forms";
import { payWayOf } from "../../../../_components/pay-way";

export const metadata: Metadata = { title: "Agree rates" };

/** Slice 13.7: the first rates of a contract that started without any, on the days already worked. */
async function AgreePage({
  params,
}: {
  params: PageProps<"/app/clients/[clientId]/contracts/[contractId]/agree">["params"];
}) {
  const { clientId, contractId } = await params;
  const ctx = await clientsPageContext();
  const contract = await loadContract(ctx.supabase, ctx.organisationId, clientId, contractId);
  if (!contract) notFound();
  const back = `/app/clients/${clientId}/contracts/${contract.id}?tab=rates`;
  if (!contract.startedWithoutRates || contract.versions.length > 0 || !contract.goLiveDate) {
    redirect(back);
  }
  const state = await loadRatesWaiting(ctx.supabase, ctx.organisationId, contract.id);
  const monthly = contract.type === "fixed_monthly";
  const needed = pricesNeeded(state.posts);
  // A monthly amount covers every post: one line, named after who is there first.
  const rows: PriceRow[] = monthly
    ? [{ role: needed[0]?.role ?? contract.name.slice(0, 80), band: "standard", unit: "month" }]
    : needed;
  return (
    <>
      <PageHeader
        back={{ href: back, label: contract.name }}
        eyebrow={`${contract.clientName} · ${contract.reference}`}
        title="Agree rates"
        description="Enter what the client pays, and from when. Each day already worked takes the price for its own date. You see what it comes to before anything is saved."
      />
      <PayWayForm
        key={`way:${contract.type}:${needed.map((n) => n.unit).join()}`}
        clientId={clientId}
        contractId={contract.id}
        current={payWayOf(contract.type, state.posts)}
      />
      <AgreeRatesForm
        key={`${contract.id}:${rows.map((r) => `${r.role}|${r.band}|${r.unit}`).join()}`}
        clientId={clientId}
        contractId={contract.id}
        goLiveDate={contract.goLiveDate}
        rows={rows}
        businessType={ctx.businessType}
        canWriteOff={hasAnyPack(ctx.access, DAY_WRITERS_OFF) && canSeeArea(ctx.access, "unbilled")}
      />
      <p className="m-0 max-w-[960px] text-sm text-fg-muted">
        One contract is priced all together. If the price of one post isn&apos;t agreed, close that
        post and mark its days &quot;Won&apos;t be billed&quot;, or wait until every price is
        agreed.
      </p>
    </>
  );
}

export default function Page({
  params,
}: PageProps<"/app/clients/[clientId]/contracts/[contractId]/agree">) {
  return (
    <RouteGate href="/app/clients/[id]/contracts/[id]/agree">
      <AgreePage params={params} />
    </RouteGate>
  );
}
