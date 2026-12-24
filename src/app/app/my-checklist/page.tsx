import type { Metadata } from "next";

import { MyChecklistView } from "@/app/m/(app)/checklist/my-checklist";
import { PageHeader } from "@/components/page-header";
import { isOwner } from "@/lib/access";
import { lagosToday } from "@/lib/dates";
import { MY_CHECKLIST_NAV_ITEM } from "@/lib/nav";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadMyChecklist } from "@/server/people/checklists-data";

import { RouteGate } from "../_shell/slots";
import { NotLinked } from "../my-time/not-linked";

export const metadata: Metadata = { title: "My to-do list" };

const PATH = MY_CHECKLIST_NAV_ITEM.href;

/** What the company asks of a linked manager as a new starter (slice 2.3), as /m/checklist shows a worker. */
async function MyChecklistPage() {
  const active = (await getPageSession())?.active;
  if (!active) return null;
  const header = (
    <PageHeader
      title={MY_CHECKLIST_NAV_ITEM.label}
      description={MY_CHECKLIST_NAV_ITEM.description}
    />
  );
  if (!active.linkedWorkerId) {
    return (
      <>
        {header}
        <NotLinked organisationName={active.organisationName} owner={isOwner(active.access)} />
      </>
    );
  }
  const tasks = await loadMyChecklist(await createServerSupabase(), active.organisationId);
  return (
    <>
      {header}
      <div className="w-full max-w-xl">
        <MyChecklistView
          tasks={tasks ?? []}
          today={lagosToday()}
          hrefs={{
            "/m/letters": "/app/my-letters",
            "/m/me/documents": "/app/my-documents",
            // Somebody else enters a manager's bank details (MC.2).
            "/m/me/change": null,
          }}
        />
      </div>
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <MyChecklistPage />
      </div>
    </RouteGate>
  );
}
