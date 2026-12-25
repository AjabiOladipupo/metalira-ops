import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { hasAnyPack, isOwner } from "@/lib/access";
import { APP_MODE_SETTERS } from "@/lib/app-mode";
import { PROJECT_TOOLS_SETTERS } from "@/lib/projects";
import { STAFF_PART_SETTERS } from "@/lib/staff-parts";
import { createServerSupabase } from "@/lib/supabase/server";
import { REMINDER_SETTERS } from "@/lib/reminders";
import { suggestedWords, WORD_SETTERS } from "@/lib/words";
import { alertKey } from "@/server/alerts/keys";
import { loadCompanyBrief } from "@/server/brief/state";
import { fileSpace } from "@/server/chat/files";
import {
  loadAlertHours,
  loadChatGroups,
  loadChatGroupsPreview,
  loadChatMode,
  loadChatSwitchPreview,
} from "@/server/chat/settings";
import { getActiveCompany } from "@/server/identity/company-data";
import { pageWords } from "@/server/identity/company-words";
import { getPageSession } from "@/server/identity/session";
import { getStaffParts } from "@/server/identity/staff-parts";
import { readReminders } from "@/server/home/reminders";
import { loadProjectTools } from "@/server/projects/simple";

import { AlertHoursForm } from "../../_company/alert-hours-form";
import { AppModeForm } from "../../_company/app-mode-form";
import { BriefForm } from "../../_company/brief-form";
import { ChatForm } from "../../_company/chat-form";
import { ChatGroupsForm } from "../../_company/chat-groups-form";
import { ModulesForm } from "../../_company/modules-form";
import { ProjectToolsForm } from "../../_company/project-tools-form";
import { RemindersForm } from "../../_company/reminders-form";
import { SectionsForm } from "../../_company/sections-form";
import { StaffPartsForm } from "../../_company/staff-parts-form";
import { WordsForm } from "../../_company/words-form";
import { RouteGate } from "../../_shell/slots";
import { CompanyTabs } from "../_components/company-tabs";
import { GoToPart } from "../_components/go-to-part";
import { Section } from "../_components/section";

export const metadata: Metadata = { title: "App and features" };

/**
 * Settings > App and features (slice 13.6, split from Company): which parts of the app are on, the
 * words it uses, how much of it shows, project tools, team chat and the morning brief. The same
 * forms and the same people as when they sat on the Company page.
 */
async function AppSettings() {
  const [words, company, session] = await Promise.all([
    pageWords(),
    getActiveCompany(),
    getPageSession(),
  ]);
  if (!company || !session?.active) redirect("/no-access");
  const supabase = await createServerSupabase();
  const ownsChat = isOwner(session.active.access);
  const [projectTools, chatMode, brief, staffParts, reminders] = await Promise.all([
    loadProjectTools(supabase, company.id),
    loadChatMode(supabase, company.id),
    loadCompanyBrief(supabase, company.id),
    getStaffParts(company.id),
    readReminders(supabase, company.id),
  ]);
  const [chatPreview, chatSpace, chatGroups, chatGroupsPreview, alertHours] = await Promise.all([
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
        title="App and features"
        description="Which parts of the app you use, the words it uses, team chat and the morning brief."
      />
      <CompanyTabs current="/app/settings/app" />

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

      {/* Phase 12 wave 2: each part is off until the company turns it on. */}
      <Section
        id="personal-files"
        title="Personal files"
        description="What you keep about each person besides their record. Off until you turn it on."
      >
        <StaffPartsForm
          // Not by the switches: a save would draw it again and lose "Documents: on."
          key={`parts-${company.id}`}
          parts={staffParts}
          canSwitch={hasAnyPack(session.active.access, STAFF_PART_SETTERS)}
          locked={company.modulesLocked}
          peopleOn={company.modules.people}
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

      {/* Slice 4.5: each off until an owner or an admin switches it on. */}
      <Section
        id="reminders"
        title="Reminders"
        description="Nudges for things that are easy to miss. Off until you switch them on."
      >
        {hasAnyPack(session.active.access, REMINDER_SETTERS) ? (
          <RemindersForm key={company.id} on={[...reminders]} />
        ) : (
          <p className="m-0 text-sm text-fg-muted">Only an owner or an admin can change this.</p>
        )}
      </Section>

      <Section
        id="morning-brief"
        title="Morning brief"
        description="Lira tells each person what their day looks like, on the days they work. The app puts it together from what each person can already see. No AI writes it, and it uses none of your Lira questions."
      >
        <BriefForm mode={brief.mode} time={brief.time} canSwitch={ownsChat} />
      </Section>
      <GoToPart />
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/settings/app">
      <AppSettings />
    </RouteGate>
  );
}
