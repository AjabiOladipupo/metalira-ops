import Link from "next/link";
import { redirect } from "next/navigation";

import { DataTable } from "@/components/data-table";
import { Button } from "@/components/ui/button";
import {
  hasSetupStep,
  previousSetupStep,
  SETUP_START_PATH,
  resumeSetupSlug,
  setupStepHref,
  type SetupSlug,
} from "@/lib/company";
import { createServerSupabase } from "@/lib/supabase/server";
import { lagosToday } from "@/lib/dates";
import { HEAD_OFFICE_NAME } from "@/lib/office-sites";
import { formatRateSummary } from "@/lib/rate-cards";
import { loadCollectionRails } from "@/server/billing/collection-rails";
import { listSetupClients, type SetupClientRow } from "@/server/business/clients-data";
import { currentOrNextVersion, listContracts } from "@/server/business/contracts-data";
import { continueFromClients, finishSetup } from "@/server/identity/company-actions";
import { getPageSession } from "@/server/identity/session";
import { listOffices } from "@/server/sites/sites-data";
import {
  getActiveCompany,
  getActiveCompanyLogoUrl,
  type Company,
} from "@/server/identity/company-data";

import { BusinessForm } from "../../_company/business-form";
import { InvoicesForm } from "../../_company/invoices-form";
import { LogoForm } from "../../_company/logo-form";
import { PlanForm } from "../../_company/plan-form";
import { ImportWorkspace } from "../../people/import/_components/import-workspace";
import { QuickAddClientForm } from "./quick-add-client";
import { SetupFrame } from "./setup-frame";
import { StepForm } from "./step-form";

/**
 * The wizard's six steps. Each page under /app/setup renders one of these inside its RouteGate
 * (owner or admin only), so the session and company are read behind a Suspense boundary.
 */

async function requireCompany(): Promise<Company> {
  const company = await getActiveCompany();
  // RouteGate has already checked the session and role; no row means RLS hid it.
  if (!company) redirect("/no-access");
  return company;
}

function backHref(slug: SetupSlug, company?: Pick<Company, "businessType">): string | undefined {
  const previous = previousSetupStep(slug, company?.businessType);
  return previous ? setupStepHref(previous.slug) : undefined;
}

function resumeHref(company: Company): string {
  return setupStepHref(
    resumeSetupSlug(company.setupStep, company.setupCompletedAt !== null, company.businessType),
  );
}

/**
 * /app/setup (slice 11.5): the first-day screen until setup is done, then Home. The older steps
 * keep their own addresses.
 */
export async function ResumeSetup(): Promise<never> {
  const company = await requireCompany();
  redirect(company.setupCompletedAt === null ? SETUP_START_PATH : "/app");
}

export async function PlanStep() {
  const company = await requireCompany();
  return (
    <SetupFrame
      current="plan"
      company={company}
      title="Your plan"
      description="Choose the plan that fits. Pricing is not final yet, so nothing is charged."
    >
      <PlanForm mode="setup" plan={company.plan} expectedWorkers={company.expectedWorkers} />
    </SetupFrame>
  );
}

export async function BusinessStep() {
  const [company, logoUrl] = await Promise.all([requireCompany(), getActiveCompanyLogoUrl()]);
  return (
    <SetupFrame
      current="business"
      company={company}
      title="Your business"
      description="This goes on payslips, invoices and receipts."
    >
      <LogoForm logoUrl={logoUrl} companyName={company.name} />
      <BusinessForm mode="setup" company={company} backHref={backHref("business")} />
    </SetupFrame>
  );
}

export async function InvoicesStep() {
  const [company, session] = await Promise.all([requireCompany(), getPageSession()]);
  if (!session?.active) redirect("/no-access");
  const rails = await loadCollectionRails(
    await createServerSupabase(),
    company.id,
    session.active.access,
    { fromSetup: company.setupCompletedAt === null },
  );
  return (
    <SetupFrame
      current="invoices"
      company={company}
      title="Invoices and getting paid"
      description="Invoices go out from Metalira with your company's name; replies and a copy come to your invoice email. Clients pay into accounts you own; Metalira never holds the money."
    >
      <InvoicesForm mode="setup" company={company} rails={rails} backHref={backHref("invoices")} />
    </SetupFrame>
  );
}

function SetupClientsTable({
  rows,
  rates,
}: {
  rows: SetupClientRow[];
  /** The rate summary of each client's first open contract with a rate card. */
  rates: Map<string, string>;
}) {
  return (
    <DataTable
      caption="Clients added"
      columns={[
        { key: "client", header: "Client", cell: (row) => <strong>{row.name}</strong> },
        {
          key: "email",
          header: "Billing email",
          cell: (row) => row.billingEmail ?? <span className="text-fg-muted">Not set</span>,
        },
        {
          key: "site",
          header: "Site",
          cell: (row) =>
            row.siteNames.length ? (
              row.siteNames.join(", ")
            ) : (
              <span className="text-fg-muted">Not set</span>
            ),
        },
        {
          key: "rate",
          header: "Rate",
          cell: (row) =>
            rates.get(row.id) ?? (
              <Link href={`/app/clients/${row.id}/contracts/new`}>Add a contract</Link>
            ),
        },
      ]}
      rows={rows}
      getRowId={(row) => row.id}
      empty={
        <p className="m-0 px-4 py-6 text-center text-sm text-fg-muted">
          No clients yet. Add the first company you work for, or skip this step.
        </p>
      }
    />
  );
}

export async function ClientsStep() {
  const company = await requireCompany();
  const supabase = await createServerSupabase();
  const [clients, contracts] = await Promise.all([
    listSetupClients(supabase, company.id),
    listContracts(supabase, company.id),
  ]);
  const today = lagosToday();
  const rates = new Map<string, string>();
  // Oldest contract first, so each client shows the rates of the contract it started with.
  for (const contract of [...contracts].reverse()) {
    if (contract.status === "ended" || rates.has(contract.clientId)) continue;
    const version = currentOrNextVersion(contract.versions, today);
    if (version) rates.set(contract.clientId, formatRateSummary(version.lines));
  }
  return (
    <SetupFrame
      current="clients"
      company={company}
      title="Clients and contracts"
      description="The companies you service. The billing email is where invoices go; rates come with each contract."
    >
      <QuickAddClientForm />
      <SetupClientsTable rows={clients} rates={rates} />
      <p className="m-0 text-sm text-fg-muted">
        Client, project and site names in your employee file are kept. New names become clients you
        can finish later under Clients.
      </p>
      <StepForm
        action={continueFromClients}
        backHref={setupStepHref("invoices")}
        // A services business has no Employees step: Continue here finishes setup (slice 3.0).
        continueLabel={company.businessType === "services" ? "Finish setup" : undefined}
      />
    </SetupFrame>
  );
}

export async function EmployeesStep({ batchId }: { batchId?: string }) {
  const company = await requireCompany();
  // A services business has no Employees step (slice 3.0): back to where it is in the wizard.
  if (!hasSetupStep("employees", company.businessType)) redirect(resumeHref(company));
  return (
    <SetupFrame
      current="employees"
      company={company}
      title="Bring in your employees"
      description="One row per employee, with who they report to and where they work."
    >
      <ImportWorkspace path="/app/setup/employees" batchId={batchId} />
      <StepForm
        action={finishSetup}
        backHref={setupStepHref("clients")}
        continueLabel="Finish setup"
      />
    </SetupFrame>
  );
}

function initials(name: string): string {
  const words = name.split(/\s+/).filter((w) => /^[\p{L}\p{N}]/u.test(w));
  return words
    .slice(0, 3)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
}

export async function ReadyStep() {
  const [company, logoUrl] = await Promise.all([requireCompany(), getActiveCompanyLogoUrl()]);
  if (company.setupCompletedAt === null) redirect(resumeHref(company));
  // Slice 6.10: until the Head office has an address and a map pin, office staff can't clock in
  // inside a geofence there, so the Ready step says so first.
  const supabase = await createServerSupabase();
  const offices = await listOffices(supabase, company.id).catch(() => []);
  const headOffice =
    offices.find((o) => o.status !== "archived" && o.name === HEAD_OFFICE_NAME) ??
    offices.find((o) => o.status !== "archived") ??
    null;
  const pinHeadOffice = headOffice !== null && headOffice.needsDetails ? headOffice : null;

  return (
    <SetupFrame current="ready" company={company} title={`${company.name} is set up`}>
      <div className="flex max-w-[680px] flex-col gap-4">
        {logoUrl ? (
          // Signed URL from private Storage; see LogoForm.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={logoUrl}
            alt={`${company.name} logo`}
            className="size-[72px] rounded-2xl border border-line object-contain"
          />
        ) : (
          <span
            aria-hidden
            className="flex size-[72px] items-center justify-center rounded-2xl bg-foreground font-display text-2xl font-bold text-background"
          >
            {initials(company.name)}
          </span>
        )}
        <p className="m-0 text-[17px] text-fg-muted">
          Workers sign in with company code{" "}
          <strong className="font-mono tracking-wider text-foreground" data-testid="company-code">
            {company.companyCode}
          </strong>
          .
          {company.sections.billing && company.invoiceEmail
            ? ` Replies to your invoices go to ${company.invoiceEmail}.`
            : null}
        </p>
        {pinHeadOffice ? (
          <div
            className="flex flex-col gap-2 rounded-xl border border-line p-4 sm:p-5"
            data-testid="pin-head-office"
          >
            <p className="m-0 text-base font-semibold">Pin your {pinHeadOffice.name}</p>
            <p className="m-0 text-sm text-fg-muted">
              Add its address and drop a pin on the map, so staff who work at your office can clock
              in there.
            </p>
            <div>
              <Button asChild variant="outline" className="h-11 rounded-lg px-4">
                <Link href={`/app/settings/offices/${pinHeadOffice.id}`}>
                  Pin {pinHeadOffice.name}
                </Link>
              </Button>
            </div>
          </div>
        ) : null}
        <div className="mt-2 flex flex-wrap gap-3">
          <Button asChild className="h-11 rounded-lg px-5">
            <Link href="/app">Go to the dashboard</Link>
          </Button>
          {company.modules.people ? (
            <Button asChild variant="outline" className="h-11 rounded-lg px-4">
              <Link href="/app/people">Add your people</Link>
            </Button>
          ) : company.sections.billing ? (
            <Button asChild variant="outline" className="h-11 rounded-lg px-4">
              <Link href="/app/clients">Add your clients</Link>
            </Button>
          ) : null}
          <Button asChild variant="outline" className="h-11 rounded-lg px-4">
            <Link href="/app/settings/company">Company settings</Link>
          </Button>
        </div>
      </div>
    </SetupFrame>
  );
}
