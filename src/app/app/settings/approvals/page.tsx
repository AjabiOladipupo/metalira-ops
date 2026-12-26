import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadExtraSetup } from "@/server/people/extra-approvals";

import { RouteGate } from "../../_shell/slots";
import { ExtraStepForm } from "./step-form";

export const metadata: Metadata = { title: "Approval steps" };

const PATH = "/app/settings/approvals";

async function Steps() {
  const active = (await getPageSession())?.active;
  if (!active) redirect(NO_ACCESS_PATH);
  const setup = await loadExtraSetup(await createServerSupabase(), active.organisationId);
  return (
    <>
      {(["leave", "expense"] as const).map((kind) => (
        <ExtraStepForm
          key={kind}
          kind={kind}
          rule={setup.rules.find((r) => r.kind === kind && r.enabled) ?? null}
          people={setup.people}
        />
      ))}
      <p className="m-0 max-w-md text-sm text-fg-muted">
        This adds a step. Today&apos;s steps stay. With it on, each step of a request is a different
        person. If the chosen approver has left, is the person asking or already approved, an owner
        or super admin gives it. Requests already waiting keep the steps they were made under.
      </p>
    </>
  );
}

/** Settings > Approval steps (slice 4.2a): one extra step for leave and for expense claims. */
export default function Page() {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <PageHeader
          back={{ href: "/app/settings", label: "Settings" }}
          eyebrow="Settings"
          title="Approval steps"
          description="Ask for one more approval on leave or expense claims. Off until you set it."
        />
        <Suspense fallback={<span aria-hidden className="h-64 w-full rounded bg-surface" />}>
          <Steps />
        </Suspense>
      </div>
    </RouteGate>
  );
}
