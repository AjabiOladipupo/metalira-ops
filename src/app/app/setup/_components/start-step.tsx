import { redirect } from "next/navigation";

import { industryAnswerFor, staffBandFor } from "@/lib/setup/answers";
import { getActiveCompany } from "@/server/identity/company-data";

import { StartForm } from "./start-form";

/**
 * The first-day screen (slice 11.5): one short screen after sign-up. A company that has already
 * finished setup, by this screen or by the old wizard, goes straight to Home.
 */
export async function StartStep() {
  const company = await getActiveCompany();
  // RouteGate has already checked the session and role; no row means RLS hid it.
  if (!company) redirect("/no-access");
  if (company.setupCompletedAt !== null) redirect("/app");

  return (
    <div className="flex flex-col gap-6">
      <div className="flex max-w-[680px] flex-col gap-1.5">
        <h1 className="m-0 type-h1">Set up your company</h1>
        <p className="m-0 type-body-lg text-fg-muted">
          Answer these and Metalira sets up the rest. You can change any of it later in Settings.
        </p>
      </div>
      <StartForm
        company={{ name: company.name, headOfficeState: company.headOfficeState }}
        suggested={{
          industry: industryAnswerFor(company.industry),
          staffBand: staffBandFor(company.expectedWorkers),
        }}
        locked={company.modulesLocked}
        sections={company.sections}
      />
    </div>
  );
}
