import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { dayCount } from "@/lib/billing/waiting-rates";
import { loadActivationContext, loadPosts } from "@/server/business/activation-data";
import { loadWaitingForRates } from "@/server/business/rates-waiting";

import { RouteGate } from "../../../../../_shell/slots";
import { EndContractForm } from "../../../../_components/activation-forms";
import { clientsPageContext } from "../../../../_components/context";

export const metadata: Metadata = { title: "End contract" };

async function EndPage({
  params,
}: {
  params: PageProps<"/app/clients/[clientId]/contracts/[contractId]/end">["params"];
}) {
  const { clientId, contractId } = await params;
  const ctx = await clientsPageContext();
  const [context, posts, unpriced] = await Promise.all([
    loadActivationContext(ctx.supabase, ctx.organisationId, contractId),
    loadPosts(ctx.supabase, ctx.organisationId, contractId, ctx.today),
    loadWaitingForRates(ctx.supabase, ctx.organisationId),
  ]);
  const waiting = unpriced.find((w) => w.contractId === contractId);
  if (!context || context.contract.clientId !== clientId) notFound();
  const base = `/app/clients/${clientId}/contracts/${contractId}`;
  if (
    !ctx.canEditContracts ||
    context.contract.status !== "active" ||
    context.contract.endReason !== null
  ) {
    redirect(`${base}?tab=posts`);
  }
  return (
    <>
      <PageHeader
        back={{ href: `${base}?tab=posts`, label: context.contract.name }}
        eyebrow={`${context.clientName} · ${context.contract.reference}`}
        title="End contract"
        description="Choose the last day you provide the service. Posts, rota requirements and rates close on that day; nothing is deleted."
      />
      {waiting && waiting.days > 0 ? (
        <p className="m-0 text-sm font-medium" data-testid="end-waiting">
          {dayCount(waiting.days)} worked so far {waiting.days === 1 ? "has" : "have"} no rate
          agreed yet. You can still agree the rates after the contract ends, or mark the days
          &quot;Won&apos;t be billed&quot;.
        </p>
      ) : null}
      <EndContractForm
        clientId={clientId}
        contractId={contractId}
        today={ctx.today}
        goLiveDate={context.contract.goLiveDate}
        endDate={context.contract.endDate}
        openPosts={posts.filter((p) => p.status === "open").length}
      />
    </>
  );
}

export default function Page({
  params,
}: PageProps<"/app/clients/[clientId]/contracts/[contractId]/end">) {
  return (
    <RouteGate href="/app/clients/[id]/contracts/[id]/end">
      <EndPage params={params} />
    </RouteGate>
  );
}
