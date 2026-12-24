import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { EXPENSE_NOT_PAID_YET } from "@/lib/expenses";
import { formatNaira } from "@/lib/money";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadExpenseState } from "@/server/people/expenses";

import { RouteGate } from "../../_shell/slots";
import { ExpenseSettingsForm } from "./settings-form";

export const metadata: Metadata = { title: "Expense claims settings" };

const PATH = "/app/settings/expenses";

async function Settings() {
  const active = (await getPageSession())?.active;
  if (!active) redirect(NO_ACCESS_PATH);
  const state = await loadExpenseState(await createServerSupabase(), active.organisationId);
  if (!state) return <p className="m-0 text-sm">This could not be loaded. Try again.</p>;
  return (
    <>
      <ExpenseSettingsForm
        enabled={state.enabled}
        limit={formatNaira(state.financeLimitKobo).replace("₦", "")}
      />
      <p className="m-0 max-w-md text-sm text-fg-muted">
        Each claim goes to the person&apos;s line manager; an owner or super admin can stand in.
        Above the limit, a second person also approves: an owner, a super admin or Finance. Nobody
        approves their own. {EXPENSE_NOT_PAID_YET}
      </p>
      <p className="m-0 text-sm">
        <Link href="/app/expenses" className="inline-flex min-h-11 items-center underline">
          Claims to approve
        </Link>
      </p>
    </>
  );
}

/** Settings > Expense claims (slice 3.2): the switch and the second-approval limit. */
export default function Page() {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <PageHeader
          back={{ href: "/app/settings", label: "Settings" }}
          eyebrow="Settings"
          title="Expense claims"
          description="A receipt is sent from the app and approved before it is paid."
        />
        <Suspense fallback={<span aria-hidden className="h-40 w-full rounded bg-surface" />}>
          <Settings />
        </Suspense>
      </div>
    </RouteGate>
  );
}
