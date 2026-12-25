import { pageSay, titleInWords } from "@/server/identity/company-words";

import { PageHeader } from "@/components/page-header";
import { billingOff, projectsOff } from "@/lib/access";
import { loadMappingTargets, loadWorkerFormOptions } from "@/server/people/people-data";
import { peoplePageContext } from "@/server/people/page-context";
import { listActivePayItems } from "@/server/payroll/pay-items";

import { RouteGate } from "../../_shell/slots";
import { WorkerForm } from "../_components/worker-form";

export const generateMetadata = titleInWords("Add {employee}");

async function NewWorker() {
  const say = await pageSay();
  const ctx = await peoplePageContext();
  const [options, { sites }, allowances] = await Promise.all([
    loadWorkerFormOptions(ctx.supabase, ctx.organisationId),
    loadMappingTargets(ctx.supabase, ctx.organisationId),
    ctx.canEditPay ? listActivePayItems(ctx.supabase, ctx.organisationId) : Promise.resolve([]),
  ]);
  const showProjects = !billingOff(ctx.access) && !projectsOff(ctx.access);
  return (
    <>
      <PageHeader
        back={{ href: "/app/people", label: "People" }}
        eyebrow="People"
        title={say("Add {employee}")}
        description={say(
          "One person at a time. To add a whole {staff|adj} list, import a file instead.",
        )}
      />
      <WorkerForm
        mode="create"
        allowances={allowances}
        options={{ ...options, sites, showProjects }}
        today={ctx.today}
        canSetPay={ctx.canEditPay}
      />
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/people/new">
      <NewWorker />
    </RouteGate>
  );
}
