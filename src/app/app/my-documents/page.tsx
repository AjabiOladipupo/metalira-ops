import type { Metadata } from "next";

import { MyDocumentsView } from "@/app/m/(app)/me/documents/documents-view";
import { PageHeader } from "@/components/page-header";
import { isOwner } from "@/lib/access";
import { lagosToday } from "@/lib/dates";
import { MY_DOCUMENTS_NAV_ITEM } from "@/lib/nav";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadMyDocuments } from "@/server/people/staff-documents-data";

import { RouteGate } from "../_shell/slots";
import { NotLinked } from "../my-time/not-linked";

export const metadata: Metadata = { title: "My documents" };

const PATH = MY_DOCUMENTS_NAV_ITEM.href;

/** A linked manager's own papers (slice 2.1), as the worker app's /m/me/documents shows them. */
async function MyDocumentsPage() {
  const active = (await getPageSession())?.active;
  if (!active) return null;
  const header = (
    <PageHeader
      title={MY_DOCUMENTS_NAV_ITEM.label}
      description={MY_DOCUMENTS_NAV_ITEM.description}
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
  const mine = await loadMyDocuments(await createServerSupabase(), active.organisationId);
  return (
    <>
      {header}
      {mine ? (
        <div className="w-full max-w-xl">
          <MyDocumentsView mine={mine} today={lagosToday()} />
        </div>
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <MyDocumentsPage />
      </div>
    </RouteGate>
  );
}
