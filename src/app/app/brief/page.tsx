import type { Metadata } from "next";
import { Suspense } from "react";

import { BriefSkeleton, BriefView } from "@/components/brief/brief-view";
import { PageHeader } from "@/components/page-header";
import { managerPageAlerts } from "@/server/alerts/page";
import { markBriefSeenAction, setMyBriefAction } from "@/server/brief/actions";
import { managerPageBrief, managerPageBriefText } from "@/server/brief/page";
import { getActiveCompany } from "@/server/identity/company-data";

import { RouteGate } from "../_shell/slots";

export const metadata: Metadata = { title: "Morning brief" };

async function MyBrief() {
  const [mine, company] = await Promise.all([managerPageBrief(), getActiveCompany()]);
  const on = mine?.state.state === "on" && !mine.state.stopped;
  return (
    <BriefView
      company={company?.name}
      mine={mine}
      brief={on ? await managerPageBriefText() : null}
      home="/app"
      alertsHref={(await managerPageAlerts()) ? "/app/settings/account#phone-alerts" : null}
      onSwitch={setMyBriefAction}
      onSeen={markBriefSeenAction}
    />
  );
}

/** Lira's morning brief for a manager (slice ML.1, docs/PHASE_14.md "What ML.1 built"). */
export default function BriefPage() {
  return (
    <RouteGate href="/app/brief">
      <PageHeader back={{ href: "/app", label: "Home" }} title="Morning brief" />
      <Suspense fallback={<BriefSkeleton />}>
        <MyBrief />
      </Suspense>
    </RouteGate>
  );
}
