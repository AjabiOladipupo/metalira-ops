import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { loadContractorsEnabled } from "@/server/payroll/contractors";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../_shell/slots";
import { ContractorsSwitchForm } from "../../payroll/contractors/forms";

export const metadata: Metadata = { title: "Contractor payments" };

const PATH = "/app/settings/contractors";

async function Settings() {
  const { supabase, organisationId } = await peoplePageContext();
  const enabled = await loadContractorsEnabled(supabase, organisationId);
  return (
    <>
      {enabled ? (
        <p className="m-0 text-sm">
          <Link
            href="/app/payroll/contractors"
            className="inline-flex min-h-11 items-center underline"
          >
            Open contractor payments
          </Link>
        </p>
      ) : null}
      <ContractorsSwitchForm enabled={enabled} />
    </>
  );
}

/** Settings > Contractor payments (slice 3.10): the switch. Owner, super admin, Finance. */
export default function Page() {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <PageHeader
          back={{ href: "/app/settings", label: "Settings" }}
          eyebrow="Settings"
          title="Contractor payments"
          description="Pay people and businesses who aren't employees, take withholding tax and pay by bank file."
        />
        <Suspense fallback={<span aria-hidden className="h-40 w-full rounded bg-surface" />}>
          <Settings />
        </Suspense>
      </div>
    </RouteGate>
  );
}
