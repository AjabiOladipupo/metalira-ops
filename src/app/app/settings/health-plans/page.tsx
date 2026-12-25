import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { loadHealthPlans, loadHealthPlansEnabled } from "@/server/people/health-plans";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../_shell/slots";
import { HealthSwitchForm, PlanForm } from "../../people/health-plans/forms";

export const metadata: Metadata = { title: "Health plans" };

const PATH = "/app/settings/health-plans";

async function Settings() {
  const { supabase, organisationId } = await peoplePageContext();
  const enabled = await loadHealthPlansEnabled(supabase, organisationId);
  if (!enabled) return <HealthSwitchForm enabled={false} />;
  const plans = await loadHealthPlans(supabase, organisationId);
  return (
    <>
      <p className="m-0 text-sm">
        <Link
          href="/app/people/health-plans"
          className="inline-flex min-h-11 items-center underline"
        >
          Open the register
        </Link>
      </p>
      <section className="flex flex-col gap-3">
        <h2 className="m-0 text-base font-semibold">Plans</h2>
        {plans.map((p) => (
          <details key={p.id} className="rounded-xl border border-line px-4 py-2">
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
              {p.providerName} · {p.planName}
              {p.retired ? " (retired)" : ""}
            </summary>
            <div className="py-2">
              <PlanForm plan={p} />
            </div>
          </details>
        ))}
        <h3 className="m-0 text-sm font-semibold">Add a plan</h3>
        <PlanForm key={plans.length} />
      </section>
      <HealthSwitchForm enabled />
    </>
  );
}

/** Settings > Health plans (slice 3.8): the switch and the plan names. Owner, super admin, HR. */
export default function Page() {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <PageHeader
          back={{ href: "/app/settings", label: "Settings" }}
          eyebrow="Settings"
          title="Health plans"
          description="A list of who is on which HMO plan. You still enrol people with the provider. No medical information is kept."
        />
        <Suspense fallback={<span aria-hidden className="h-40 w-full rounded bg-surface" />}>
          <Settings />
        </Suspense>
      </div>
    </RouteGate>
  );
}
