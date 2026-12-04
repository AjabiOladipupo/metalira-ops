import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadIncidentKinds } from "@/server/workforce/incidents-data";

import { RouteGate } from "../../_shell/slots";
import { AddKindForm, EditKindForm } from "../incident-forms";

export const metadata: Metadata = { title: "Incident kinds" };

const HREF = "/app/incidents/kinds";

async function KindsPage() {
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const supabase = await createServerSupabase();
  const kinds = await loadIncidentKinds(supabase, session.active.organisationId);
  const active = kinds.filter((k) => k.status === "active").length;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Incident kinds"
        description={`${active} in use, up to 30. Kinds are archived, never deleted, and a kind on any incident keeps its name, so past incidents keep theirs.`}
        back={{ href: "/app/incidents", label: "Incidents" }}
      />
      <div className="max-w-2xl rounded-xl border border-line p-4">
        <AddKindForm />
      </div>
      <ul className="m-0 flex max-w-2xl list-none flex-col gap-3 p-0" data-testid="incident-kinds">
        {kinds.map((kind) => (
          <li key={kind.id} className="rounded-xl border border-line p-4">
            <EditKindForm kind={kind} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The company's incident kinds (slice L2.17): owner, admin and ops manager add and edit. */
export default function Page() {
  return (
    <RouteGate href={HREF}>
      <KindsPage />
    </RouteGate>
  );
}
