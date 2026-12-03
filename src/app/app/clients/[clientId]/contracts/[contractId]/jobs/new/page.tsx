import { hasAnyPack } from "@/lib/access";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { loadContract } from "@/server/business/contracts-data";
import { JOB_RECORDERS } from "@/server/business/invoicing/jobs";
import { jobRateOptions, loadJobWorkers } from "@/server/business/invoicing/jobs-data";

import { RouteGate } from "../../../../../../_shell/slots";
import { RecordJobForm } from "../../../../../_components/job-forms";
import { clientsPageContext } from "../../../../../_components/context";

export const metadata: Metadata = { title: "Record a completed job" };

/**
 * "Record a completed job" on a live per_job contract (slice 6.1, docs/PHASE_6.md decision 5):
 * the day, site, job rate, how many, a description and who did it. It is billable at once. A
 * services company may leave the site out (Freelancer pack FP.2).
 */
async function RecordJobPage({
  params,
}: {
  params: PageProps<"/app/clients/[clientId]/contracts/[contractId]/jobs/new">["params"];
}) {
  const { clientId, contractId } = await params;
  const ctx = await clientsPageContext();
  const contract = await loadContract(ctx.supabase, ctx.organisationId, clientId, contractId);
  if (!contract) notFound();
  const back = `/app/clients/${clientId}/contracts/${contract.id}?tab=jobs`;
  if (
    !hasAnyPack(ctx.access, JOB_RECORDERS) ||
    contract.type !== "per_job" ||
    contract.status === "draft" ||
    contract.goLiveDate === null
  ) {
    redirect(back);
  }
  const rates = jobRateOptions(contract.versions);
  const workers = await loadJobWorkers(ctx.supabase, ctx.organisationId);
  const maxDate =
    contract.endDate !== null && contract.endDate < ctx.today ? contract.endDate : ctx.today;
  return (
    <>
      <PageHeader
        back={{ href: back, label: contract.name }}
        eyebrow={`${contract.clientName} · ${contract.reference}`}
        title="Record a completed job"
        description="Billable at once at the job rate in force on the day it was done. It shows on Unbilled work until it is invoiced."
      />
      {rates.length === 0 ? (
        <p className="m-0 text-sm">
          This contract&apos;s rate card has no job rate. Add a line per job to the rate card first.
        </p>
      ) : (
        <RecordJobForm
          clientId={clientId}
          contractId={contract.id}
          sites={contract.sites.map((s) => ({ value: s.id, label: s.name }))}
          rates={rates}
          workers={workers}
          today={maxDate}
          minDate={contract.goLiveDate}
          maxDate={maxDate}
          back={back}
          noFixedSite={ctx.businessType === "services"}
        />
      )}
    </>
  );
}

export default function Page({
  params,
}: PageProps<"/app/clients/[clientId]/contracts/[contractId]/jobs/new">) {
  return (
    <RouteGate href="/app/clients/[id]/contracts/[id]/jobs/new">
      <RecordJobPage params={params} />
    </RouteGate>
  );
}
