import Link from "next/link";

import { Button } from "@/components/ui/button";
import { canSeeArea, hasAnyPack } from "@/lib/access";
import {
  NO_RATE_YET,
  RATE_WAIT_LIMIT_DAYS,
  waitingText,
  type WaitingContract,
} from "@/lib/billing/waiting-rates";
import { pageSay } from "@/server/identity/company-words";
import type { ContractDetail } from "@/server/business/contracts-data";
import {
  DAY_WRITERS_OFF,
  loadRatesWaiting,
  loadWaitingForRates,
} from "@/server/business/rates-waiting";

import type { ClientsPageContext } from "./context";
import { payWayOf } from "./pay-way";
import { PayWayForm, TakeBackRatesForm, WriteOffSection } from "./waiting-forms";

/**
 * Slice 13.7: on the Rate card tab of a contract that started without rates: what waits, "Agree
 * rates", how the client pays meanwhile, days that won't be billed, and taking a wrong price back.
 */
export async function WaitingSection({
  ctx,
  contract,
}: {
  ctx: ClientsPageContext;
  contract: ContractDetail;
}) {
  if (!contract.goLiveDate) return null;
  const say = await pageSay();
  const [state, waiting] = await Promise.all([
    loadRatesWaiting(ctx.supabase, ctx.organisationId, contract.id),
    contract.versions.length === 0
      ? loadWaitingForRates(ctx.supabase, ctx.organisationId)
      : ([] as WaitingContract[]),
  ]);
  const mine = waiting.find((w) => w.contractId === contract.id);
  const last =
    contract.endDate !== null && contract.endDate < ctx.today ? contract.endDate : ctx.today;
  const postName = new Map(state.posts.map((p) => [p.id, p.name]));
  return (
    <div className="flex flex-col gap-4">
      {state.waiting ? (
        <section
          aria-labelledby="no-rate-contract"
          data-testid="contract-no-rate"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface p-4"
        >
          <div className="flex min-w-0 flex-[1_1_18rem] flex-col gap-1">
            <h2 id="no-rate-contract" className="m-0 type-h3">
              {NO_RATE_YET}
            </h2>
            <p className="m-0 text-sm">
              {mine
                ? `${waitingText(mine)}${mine.monthly ? " (calendar days: this client pays by the month)" : ""}.`
                : "Work starts later, so no days wait yet."}{" "}
              {mine && mine.ageDays > RATE_WAIT_LIMIT_DAYS ? "That is too long. " : ""}
              <span className="text-fg-muted">
                {say(
                  "These days are kept off invoices until you agree a price. {Workers} are paid as usual.",
                )}
              </span>
            </p>
          </div>
          {ctx.canEditContracts ? (
            <Button asChild className="h-11 px-5">
              <Link href={`/app/clients/${contract.clientId}/contracts/${contract.id}/agree`}>
                Agree rates
              </Link>
            </Button>
          ) : null}
        </section>
      ) : null}
      {state.waiting && ctx.canEditContracts && !state.work_invoiced ? (
        <PayWayForm
          key={`${contract.type}:${state.posts.map((p) => p.unit).join()}`}
          clientId={contract.clientId}
          contractId={contract.id}
          current={payWayOf(contract.type, state.posts)}
        />
      ) : null}
      {!state.waiting && !state.invoiced && ctx.canEditContracts ? (
        <TakeBackRatesForm clientId={contract.clientId} contractId={contract.id} />
      ) : null}
      <WriteOffSection
        contractId={contract.id}
        posts={state.posts.map((p) => ({ id: p.id, name: p.name }))}
        monthly={contract.type === "fixed_monthly"}
        from={contract.goLiveDate}
        to={last}
        writtenOff={state.write_offs.map((w) => ({
          id: w.id,
          what: w.post_id ? (postName.get(w.post_id) ?? "A post") : "Every post",
          from: w.from,
          to: w.to,
          reason: w.reason,
        }))}
        canChange={hasAnyPack(ctx.access, DAY_WRITERS_OFF) && canSeeArea(ctx.access, "unbilled")}
        waiting={state.waiting && contract.goLiveDate <= last}
      />
    </div>
  );
}
