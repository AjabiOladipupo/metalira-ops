import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadPurchaseState } from "@/server/business/purchases";
import { getPageSession } from "@/server/identity/session";

import { RouteGate } from "../../_shell/slots";
import { BillsNeedRequestForm, BuyingSwitchForm, FirstApproverForm } from "./forms";

export const metadata: Metadata = { title: "Buying settings" };

const PATH = "/app/settings/purchases";

const ROLE_NAMES: Record<string, string> = {
  owner: "owner",
  admin: "admin",
  finance: "Finance",
  ops_manager: "operations manager",
};

async function Settings() {
  const active = (await getPageSession())?.active;
  if (!active) redirect(NO_ACCESS_PATH);
  const supabase = await createServerSupabase();
  const [state, company] = await Promise.all([
    loadPurchaseState(supabase, active.organisationId),
    supabase
      .from("organisations")
      .select("bills_need_request")
      .eq("id", active.organisationId)
      .single(),
  ]);
  if (!state || company.error) {
    return <p className="m-0 text-sm">This could not be loaded. Try again.</p>;
  }
  return (
    <>
      <BuyingSwitchForm enabled={state.enabled} />
      {state.enabled && state.canSwitch ? (
        <BillsNeedRequestForm required={company.data.bills_need_request} />
      ) : null}
      {state.canChoose ? (
        <FirstApproverForm
          current={state.firstApproverOk ? (state.firstApproverId ?? "") : ""}
          options={state.candidates.map((c) => ({
            value: c.userId,
            label: `${c.name} (${c.roles.map((r) => ROLE_NAMES[r] ?? r).join(", ")})`,
          }))}
        />
      ) : (
        <p className="m-0 text-sm">
          Approves first: {state.firstApproverName ?? "nobody yet"}. Only an owner changes this.
        </p>
      )}
      {state.firstApproverName && !state.firstApproverOk ? (
        <p role="status" className="m-0 max-w-md text-sm font-medium">
          {state.firstApproverName} can no longer approve. Requests wait until an owner chooses
          someone else.
        </p>
      ) : null}
      <p className="m-0 max-w-md text-sm text-fg-muted">
        A request goes to this person, then to an owner. An owner&apos;s own request is decided by
        this person alone. Nobody approves their own; if the only owner is also this person, their
        own request is recorded as approved with no second approver. No money moves.
      </p>
      <p className="m-0 text-sm">
        <Link href="/app/purchases" className="inline-flex min-h-11 items-center underline">
          Purchase requests
        </Link>
      </p>
    </>
  );
}

/** Settings > Buying (slice 6.2): the switch and who approves first. */
export default function Page() {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <PageHeader
          back={{ href: "/app/settings", label: "Settings" }}
          eyebrow="Settings"
          title="Buying"
          description="Purchase requests, and who approves them."
        />
        <Suspense fallback={<span aria-hidden className="h-40 w-full rounded bg-surface" />}>
          <Settings />
        </Suspense>
      </div>
    </RouteGate>
  );
}
