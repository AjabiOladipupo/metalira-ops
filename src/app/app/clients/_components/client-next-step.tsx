import Link from "next/link";
import { Suspense } from "react";

import { hasAnyPack } from "@/lib/access";
import { INVOICE_DRAFTERS } from "@/server/business/invoicing/invoices";
import { Button } from "@/components/ui/button";
import { clientNextStep } from "@/lib/billing/chain";
import { defaultUpTo } from "@/lib/billing/unbilled";
import { loadUnbilledQueue, UNBILLED_READERS } from "@/server/business/invoicing/unbilled";

import { canOpenPages } from "../../_shell/can-open";
import type { ClientsPageContext } from "./context";

interface ClientNextStepProps {
  ctx: ClientsPageContext;
  client: { id: string; name: string; needsDetails: boolean };
  activeContracts: number;
  /** Contracts started but not activated; the id when there is exactly one. */
  draftContracts: number;
  draftContractId: string | null;
}

async function NextStepInner({
  ctx,
  client,
  activeContracts,
  draftContracts,
  draftContractId,
}: ClientNextStepProps) {
  const canOpenReadyToBill =
    hasAnyPack(ctx.access, UNBILLED_READERS) &&
    (await canOpenPages("/app/unbilled"))["/app/unbilled"];
  // The queue is read only when the next step depends on it: details and a contract come first.
  let toDraft: number | null = null;
  if (!client.needsDetails && activeContracts > 0 && canOpenReadyToBill) {
    try {
      const queue = await loadUnbilledQueue(ctx.supabase, ctx.organisationId, {
        upTo: defaultUpTo(ctx.today),
        billToToday: false,
        clientIds: [client.id],
      });
      toDraft = queue.invoiceCount;
    } catch (e) {
      // Unknown, not "nothing": the button still opens Ready to bill.
      console.error(`client_next_step.read_failed: ${e instanceof Error ? e.name : "unknown"}`);
    }
  }
  const next = clientNextStep({
    archived: false,
    needsDetails: client.needsDetails,
    activeContracts,
    draftContracts,
    draftContractId,
    toDraft,
    clientId: client.id,
    canEditClient: ctx.canEdit,
    canEditContracts: ctx.canEditContracts,
    canOpenReadyToBill,
    canDraft: hasAnyPack(ctx.access, INVOICE_DRAFTERS),
  });
  if (!next) return null;
  return (
    <section
      aria-label="Next step"
      data-testid="client-next-step"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface p-4"
    >
      <p className="m-0 min-w-0 flex-[1_1_18rem] text-sm">{next.text}</p>
      {next.label && next.href ? (
        <Button asChild className="h-11 rounded-lg px-5">
          <Link href={next.href} data-testid="client-next-button">
            {next.label}
          </Link>
        </Button>
      ) : null}
    </section>
  );
}

/**
 * The next step on a client's page (slice 11.10): billing details, then a contract, then Ready to
 * bill with the number of invoices waiting for this client. Streams in on its own, so the client
 * page doesn't wait for the price of the queue.
 */
export function ClientNextStep(props: ClientNextStepProps) {
  return (
    <Suspense fallback={null}>
      <NextStepInner {...props} />
    </Suspense>
  );
}
