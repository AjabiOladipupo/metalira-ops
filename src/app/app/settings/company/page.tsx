import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { hasAnyPack, isOwner } from "@/lib/access";
import { planName } from "@/lib/company";
import { COMPANY_EXPORTERS } from "@/lib/data-export";
import { CUSTOMER_DPA, WORKER_PRIVACY_NOTICE, showsDraftBadge } from "@/lib/legal/documents";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadCollectionRails } from "@/server/billing/collection-rails";
import { getActiveCompany, getActiveCompanyLogoUrl } from "@/server/identity/company-data";
import { pageSay } from "@/server/identity/company-words";
import { getPageSession } from "@/server/identity/session";
import { legalDocsApproved, legalDocumentApproved } from "@/server/legal/approved";
import { loadDpaView } from "@/server/legal/dpa";
import { countPeopleAtSites, listOffices } from "@/server/sites/sites-data";

import { BusinessForm } from "../../_company/business-form";
import { DataProtection } from "../../_company/data-protection";
import { InvoicesForm } from "../../_company/invoices-form";
import { LogoForm } from "../../_company/logo-form";
import { PlanForm } from "../../_company/plan-form";
import { RouteGate } from "../../_shell/slots";
import { clientsPageContext } from "../../clients/_components/context";
import { CompanyTabs } from "../_components/company-tabs";
import { Section } from "../_components/section";
import { MovedParts } from "./_components/moved-parts";
import { OfficesCard } from "./_components/offices-card";

export const metadata: Metadata = { title: "Company details" };

/**
 * Company details: who the company is, its offices, invoices, data protection and plan, each saved
 * on its own. Owner and admin only. Slice 13.6 moved the rest to App and features, Attendance and
 * Lira (src/lib/company-settings.ts); old links to those parts go on to them.
 */
async function CompanySettings() {
  const [say, company, logoUrl, session] = await Promise.all([
    pageSay(),
    getActiveCompany(),
    getActiveCompanyLogoUrl(),
    getPageSession(),
  ]);
  if (!company || !session?.active) redirect("/no-access");
  const supabase = await createServerSupabase();
  const [rails, offices, ctx, dpa] = await Promise.all([
    loadCollectionRails(supabase, company.id, session.active.access),
    listOffices(supabase, company.id),
    clientsPageContext(),
    loadDpaView(supabase, company.id, session.user.id, legalDocumentApproved(CUSTOMER_DPA)),
  ]);
  const mapped = await countPeopleAtSites(
    supabase,
    company.id,
    offices.map((o) => o.id),
    ctx.today,
  );

  return (
    <>
      <PageHeader
        back={{ href: "/app/settings", label: "Settings" }}
        eyebrow="Settings"
        title="Company details"
        description={`${planName(company.plan)} plan · company code ${company.companyCode}`}
      />
      <CompanyTabs current="/app/settings/company" />

      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl bg-surface p-5">
        <div className="flex flex-col gap-1">
          <span className="type-label text-fg-muted">Company code</span>
          <span
            className="font-mono text-2xl font-semibold tracking-[0.2em]"
            data-testid="company-code"
          >
            {company.companyCode}
          </span>
        </div>
        <p className="m-0 max-w-md text-sm text-fg-muted">
          {say(
            "{Workers} type this with their staff ID and PIN to sign in on their phone. It never changes.",
          )}
        </p>
      </div>

      <Section
        id="business-details"
        title="Business details"
        description={
          company.sections.billing
            ? "This goes on payslips, invoices and receipts."
            : "This goes on payslips."
        }
      >
        <LogoForm
          logoUrl={logoUrl}
          companyName={company.name}
          logoKind={
            company.logoPath
              ? company.logoPath.toLowerCase().endsWith(".svg")
                ? "svg"
                : "png"
              : null
          }
          printPreview={{ name: company.legalName ?? company.name }}
        />
        <BusinessForm mode="settings" company={company} />
      </Section>

      <Section
        id="head-office"
        title="Head office"
        description={
          company.sections.billing
            ? say(
                "Where {staff} who don't work at a client's site are mapped: HR, finance, operations and admin. They clock in here, and their pay is overhead, never a client's labour cost.",
              )
            : say("Your head office and {branches}: where your {staff} work and clock in.")
        }
      >
        <OfficesCard offices={offices} mapped={mapped} canEdit={ctx.canEdit} />
      </Section>

      {/* Slice 12.0: nothing about invoices while Clients and billing is off. */}
      {company.sections.billing ? (
        <Section
          id="invoices-payments"
          title="Invoices and payments"
          description="Invoices go out from Metalira with your company's name; replies and a copy come to your invoice email. Clients pay into accounts you own."
        >
          <InvoicesForm mode="settings" company={company} rails={rails} />
        </Section>
      ) : null}

      <Section
        id="data-protection"
        title="Data protection"
        description="Metalira keeps and processes your company's data for you under a Data Processing Agreement. Your company decides what is recorded and why."
      >
        <DataProtection
          state={dpa.state}
          version={dpa.version}
          draft={showsDraftBadge(CUSTOMER_DPA, legalDocsApproved())}
          canAccept={isOwner(session.active.access)}
          acceptances={dpa.acceptances}
          dpaHref={CUSTOMER_DPA.path}
          noticeHref={WORKER_PRIVACY_NOTICE.path}
        />
      </Section>

      <Section
        id="plan"
        title="Plan"
        description="What you expect to use, for setting up. What you pay for is on Your Metalira plan."
      >
        <PlanForm mode="settings" plan={company.plan} expectedWorkers={company.expectedWorkers} />
      </Section>

      {hasAnyPack(session.active.access, COMPANY_EXPORTERS) ? (
        <Section
          id="data-and-export"
          title="Data and export"
          description="Download everything the company holds, answer a person's request for their data, or close the account."
        >
          <p className="m-0 text-sm">
            <Link href="/app/settings/data" className="text-signal">
              Open Data and export
            </Link>
          </p>
        </Section>
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/settings/company">
      <MovedParts />
      <CompanySettings />
    </RouteGate>
  );
}
