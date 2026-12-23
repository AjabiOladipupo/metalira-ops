import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { isOwner } from "@/lib/access";
import { lagosToday } from "@/lib/dates";
import { createServerSupabase } from "@/lib/supabase/server";
import { workerLiraWaitingMessage } from "@/lib/worker-lira";
import { getActiveCompany } from "@/server/identity/company-data";
import { getPageSession } from "@/server/identity/session";
import { liraConnected, liraSupervisorsOn } from "@/server/lira/config";
import { loadMonthUsage } from "@/server/lira/usage";
import { workerLiraGate } from "@/server/lira/worker/config";
import { loadWorkerLiraSettings } from "@/server/lira/worker/settings";

import { LiraForm } from "../../_company/lira-form";
import { WorkerLiraForm } from "../../_company/worker-lira-form";
import { RouteGate } from "../../_shell/slots";
import { CompanyTabs } from "../_components/company-tabs";
import { GoToPart } from "../_components/go-to-part";
import { Section } from "../_components/section";

export const metadata: Metadata = { title: "Lira settings" };

/** The first moment of this month in Lagos (UTC+1, no daylight saving), for Lira's usage line. */
function lagosMonthStart(): string {
  return `${lagosToday().slice(0, 7)}-01T00:00:00+01:00`;
}

/**
 * Settings > Lira (slice 13.6, split from Company): the owner's switch for managers and the one
 * for workers. Admins see both without the switch, as before.
 */
async function LiraSettings() {
  const [company, session] = await Promise.all([getActiveCompany(), getPageSession()]);
  if (!company || !session?.active) redirect("/no-access");
  const supabase = await createServerSupabase();
  const [liraUsage, workerLira] = await Promise.all([
    loadMonthUsage(supabase, company.id, lagosMonthStart()),
    loadWorkerLiraSettings(supabase, company.id),
  ]);

  return (
    <>
      <PageHeader
        back={{ href: "/app/settings", label: "Settings" }}
        eyebrow="Settings"
        title="Lira"
        description="An assistant that answers managers' questions in plain English, with a link to the screen that shows the full answer."
      />
      <CompanyTabs current="/app/settings/lira" />

      <Section id="lira" title="Lira for managers">
        <LiraForm
          enabled={company.liraEnabled}
          canSwitch={isOwner(session.active.access)}
          connected={liraConnected()}
          supervisors={liraSupervisorsOn()}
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
      <GoToPart />
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/settings/lira">
      <LiraSettings />
    </RouteGate>
  );
}
