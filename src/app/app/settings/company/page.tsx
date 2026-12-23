import { pageWords } from "@/server/identity/company-words";
import { sayWith, suggestedWords, WORD_SETTERS } from "@/lib/words";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { hasAnyPack, isOwner } from "@/lib/access";
import { COMPANY_EXPORTERS } from "@/lib/data-export";
import { PageHeader } from "@/components/page-header";
import { planName } from "@/lib/company";
import { CUSTOMER_DPA, WORKER_PRIVACY_NOTICE, showsDraftBadge } from "@/lib/legal/documents";
import { lagosToday } from "@/lib/dates";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadCollectionRails } from "@/server/billing/collection-rails";
import { loadAttendanceSettings } from "@/server/identity/attendance-settings";
import { getActiveCompany, getActiveCompanyLogoUrl } from "@/server/identity/company-data";
import { getPageSession } from "@/server/identity/session";
import { legalDocsApproved, legalDocumentApproved } from "@/server/legal/approved";
import { loadDpaView } from "@/server/legal/dpa";
import { liraConnected } from "@/server/lira/config";
import { loadMonthUsage } from "@/server/lira/usage";
import { workerLiraGate } from "@/server/lira/worker/config";
import { loadWorkerLiraSettings } from "@/server/lira/worker/settings";
import { workerLiraWaitingMessage } from "@/lib/worker-lira";
import { countPeopleAtSites, listOffices } from "@/server/sites/sites-data";
import { loadProjectTools } from "@/server/projects/simple";
import { fileSpace } from "@/server/chat/files";
import { alertKey } from "@/server/alerts/keys";
import {
  loadAlertHours,
  loadChatGroups,
  loadChatGroupsPreview,
  loadChatMode,
  loadChatSwitchPreview,
} from "@/server/chat/settings";
import { loadCompanyBrief } from "@/server/brief/state";
import { PROJECT_TOOLS_SETTERS } from "@/lib/projects";
import { APP_MODE_SETTERS } from "@/lib/app-mode";

import { AttendanceForm } from "../../_company/attendance-form";
import { DataProtection } from "../../_company/data-protection";
import { BusinessForm } from "../../_company/business-form";
import { InvoicesForm } from "../../_company/invoices-form";
import { AppModeForm } from "../../_company/app-mode-form";
import { AlertHoursForm } from "../../_company/alert-hours-form";
import { BriefForm } from "../../_company/brief-form";
import { ChatForm } from "../../_company/chat-form";
import { ChatGroupsForm } from "../../_company/chat-groups-form";
import { LiraForm } from "../../_company/lira-form";
import { ProjectToolsForm } from "../../_company/project-tools-form";
import { WorkerLiraForm } from "../../_company/worker-lira-form";
import { LogoForm } from "../../_company/logo-form";
import { ModulesForm } from "../../_company/modules-form";
import { SectionsForm } from "../../_company/sections-form";
import { WordsForm } from "../../_company/words-form";
import { PlanForm } from "../../_company/plan-form";
import { RouteGate } from "../../_shell/slots";
import { clientsPageContext } from "../../clients/_components/context";
import { OfficesCard } from "./_components/offices-card";

export const metadata: Metadata = { title: "Company settings" };

function Section({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-5 border-t border-line pt-7">
      <div className="flex flex-col gap-1">
        <h2 id={id} className="m-0 type-h2">
          {title}
        </h2>
        {description ? <p className="m-0 text-sm text-fg-muted">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

/** The first moment of this month in Lagos (UTC+1, no daylight saving), for Lira's usage line. */
function lagosMonthStart(): string {
  return `${lagosToday().slice(0, 7)}-01T00:00:00+01:00`;
}

/** The setup wizard's forms on one page, each saved on its own. Owner and admin only. */
async function CompanySettings() {
  const words = await pageWords();
  const say = sayWith(words);
  const [company, logoUrl, session] = await Promise.all([
    getActiveCompany(),
    getActiveCompanyLogoUrl(),
    getPageSession(),
  ]);
  if (!company || !session?.active) redirect("/no-access");
  const supabase = await createServerSupabase();
  const approved = legalDocsApproved();
  const [
    rails,
    attendance,
    offices,
    ctx,
    liraUsage,
    dpa,
    workerLira,
    projectTools,
    chatMode,
    brief,
  ] = await Promise.all([
    loadCollectionRails(supabase, company.id, session.active.access),
    loadAttendanceSettings(company.id),
    listOffices(supabase, company.id),
    clientsPageContext(),
    loadMonthUsage(supabase, company.id, lagosMonthStart()),
    loadDpaView(supabase, company.id, session.user.id, legalDocumentApproved(CUSTOMER_DPA)),
    loadWorkerLiraSettings(supabase, company.id),
    loadProjectTools(supabase, company.id),
    loadChatMode(supabase, company.id),
    loadCompanyBrief(supabase, company.id),
  ]);
  const ownsChat = isOwner(session.active.access);
  const [mapped, chatPreview, chatSpace, chatGroups, chatGroupsPreview, alertHours] =
    await Promise.all([
      countPeopleAtSites(
        supabase,
        company.id,
        offices.map((o) => o.id),
        ctx.today,
      ),
      ownsChat && chatMode !== "managers" ? loadChatSwitchPreview(supabase, company.id) : null,
      // A line under the switch: the page opens without it.
      fileSpace({ supabase, organisationId: company.id }).catch(() => null),
      chatMode === "off" ? {} : loadChatGroups(supabase, company.id),
      ownsChat && chatMode !== "off" ? loadChatGroupsPreview(supabase, company.id) : null,
      // Slice 14.5: only while the server can send phone alerts.
      chatMode === "everyone" && alertKey() ? loadAlertHours(supabase, company.id) : null,
    ]);

  return (
    <>
      <PageHeader
        back={{ href: "/app/settings", label: "Settings" }}
        eyebrow="Settings"
        title="Company"
        description={`${planName(company.plan)} plan · company code ${company.companyCode}`}
      />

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
        id="modules"
        title="Modules"
        description="Switch off the parts of the app your business doesn't use. Nothing is deleted, and turning a part back on shows everything again."
      >
        <ModulesForm
          key={JSON.stringify(company.modules)}
          modules={company.modules}
          locked={company.modulesLocked}
        />
        <SectionsForm
          key={`sections-${JSON.stringify(company.sections)}`}
          sections={company.sections}
          locked={company.modulesLocked}
        />
      </Section>

      {/* Slice 12.5: own words, from fixed lists. */}
      <Section
        id="words"
        title="Words"
        description={
          company.sections.billing
            ? "What your screens and Lira call your own premises and your people. A client's site is still called a site. Emails, PDFs, help pages and notices keep the app's words."
            : "What your screens and Lira call your premises and your people. Emails, PDFs, help pages and notices keep the app's words."
        }
      >
        <WordsForm
          key={company.id}
          words={{ place: words.place, people: words.people }}
          suggestion={company.sections.billing ? null : suggestedWords(company.industry)}
          canChange={hasAnyPack(session.active.access, WORD_SETTERS)}
        />
      </Section>

      <Section
        id="app-mode"
        title="How much of the app to show"
        description={`Keep it simple gives a shorter menu: Costs and Stores are left out${company.sections.billing ? " and Ready to bill sits inside Invoices" : ""}. Show everything is the full menu. Nothing is deleted, locked or switched off, and a page you open by its link still works.`}
      >
        <AppModeForm
          mode={company.appMode}
          canSwitch={hasAnyPack(session.active.access, APP_MODE_SETTERS)}
        />
      </Section>

      {company.sections.projects ? (
        <Section
          id="project-tools"
          title="Project tools"
          description={`Simple keeps a project to tasks${company.sections.billing ? ", stages and billing" : " and stages"}. Advanced adds targets, risks, budgets and two-person stage checks. Nothing is deleted when you switch.`}
        >
          <ProjectToolsForm
            mode={projectTools}
            canSwitch={hasAnyPack(session.active.access, PROJECT_TOOLS_SETTERS)}
          />
        </Section>
      ) : null}

      {/* Late and no-show rules belong to Shifts: hidden while it is switched off (slice 3.0). */}
      {attendance && company.modules.shifts ? (
        <Section
          id="attendance"
          title="Attendance"
          description="When a clock-in counts as late, and when a missing one counts as a no-show."
        >
          <AttendanceForm settings={attendance} />
        </Section>
      ) : null}

      <Section
        id="team-chat"
        title="Team chat"
        description="Lets people in the company message each other. A chat is read only by the people in it: owners, HR and Metalira support can't open one they aren't in."
      >
        <ChatForm mode={chatMode} canSwitch={ownsChat} preview={chatPreview} space={chatSpace} />
        {chatMode === "off" ? null : (
          <ChatGroupsForm
            key={chatMode}
            groups={chatGroups}
            canSwitch={ownsChat}
            preview={chatGroupsPreview}
          />
        )}
        {alertHours ? <AlertHoursForm {...alertHours} canChange={ownsChat} /> : null}
      </Section>

      <Section
        id="morning-brief"
        title="Morning brief"
        description="Lira tells each person what their day looks like, on the days they work. The app puts it together from what each person can already see. No AI writes it, and it uses none of your Lira questions."
      >
        <BriefForm mode={brief.mode} time={brief.time} canSwitch={ownsChat} />
      </Section>

      <Section
        id="lira"
        title="Lira"
        description="An assistant that answers managers' questions in plain English, with a link to the screen that shows the full answer."
      >
        <LiraForm
          enabled={company.liraEnabled}
          canSwitch={isOwner(session.active.access)}
          connected={liraConnected()}
          usage={liraUsage}
        />
        <WorkerLiraForm
          enabled={workerLira.enabled}
          dailyCap={workerLira.dailyCap}
          canSwitch={isOwner(session.active.access)}
          waiting={
            [
              // Slice AP.3 re-review L-a: worker Lira needs Lira on for the company.
              !company.liraEnabled || company.modulesLocked.includes("lira")
                ? "Needs Lira on for the company."
                : null,
              workerLiraWaitingMessage(workerLiraGate()),
            ]
              .filter(Boolean)
              .join(" ") || null
          }
          usage={workerLira.usage}
        />
      </Section>

      <Section
        id="data-protection"
        title="Data protection"
        description="Metalira keeps and processes your company's data for you under a Data Processing Agreement. Your company decides what is recorded and why."
      >
        <DataProtection
          state={dpa.state}
          version={dpa.version}
          draft={showsDraftBadge(CUSTOMER_DPA, approved)}
          canAccept={isOwner(session.active.access)}
          acceptances={dpa.acceptances}
          dpaHref={CUSTOMER_DPA.path}
          noticeHref={WORKER_PRIVACY_NOTICE.path}
        />
      </Section>

      <Section id="plan" title="Plan">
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
      <CompanySettings />
    </RouteGate>
  );
}
