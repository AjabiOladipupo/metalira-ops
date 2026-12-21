import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { localInputValue } from "@/lib/incidents";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { incidentTimeZone } from "@/server/workforce/incidents";
import { loadIncidentKinds, loadIncidentSites } from "@/server/workforce/incidents-data";

import { canOpenPages } from "../../_shell/can-open";
import { RouteGate } from "../../_shell/slots";
import { LogIncidentForm } from "../incident-forms";

export const metadata: Metadata = { title: "Log an incident" };

const HREF = "/app/incidents/new";

async function NewIncidentPage({
  searchParams,
}: {
  searchParams: PageProps<"/app/incidents/new">["searchParams"];
}) {
  const query = await searchParams;
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId } = session.active;
  const supabase = await createServerSupabase();
  const [timeZone, sites, kinds] = await Promise.all([
    incidentTimeZone(supabase, organisationId),
    loadIncidentSites(supabase, organisationId),
    loadIncidentKinds(supabase, organisationId),
  ]);
  const active = sites.filter((s) => s.status === "active");
  const canClients = await canOpenPages("/app/clients");
  const requested = Array.isArray(query.site) ? query.site[0] : query.site;
  const defaultSiteId = active.some((s) => s.id === requested)
    ? requested!
    : active.length === 1
      ? active[0]!.id
      : null;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Log an incident"
        description="Saved as sent: later changes are notes or corrections with a reason."
        back={{ href: "/app/incidents", label: "Incidents" }}
      />
      {active.length === 0 ? (
        <EmptyState
          message="No sites to log at. Add a client site or an office first."
          action={
            canClients["/app/clients"] ? (
              <Button asChild variant="outline">
                <Link href="/app/clients">Open clients</Link>
              </Button>
            ) : undefined
          }
          noAction="Roles that can't open Clients see the sentence only."
          help="add-a-site"
        />
      ) : (
        <LogIncidentForm
          sites={active.map((s) => ({ id: s.id, label: s.label }))}
          kinds={kinds.filter((k) => k.status === "active")}
          now={localInputValue(new Date(), timeZone)}
          timeZoneLabel={timeZone === "Africa/Lagos" ? "Lagos" : timeZone}
          defaultSiteId={defaultSiteId}
        />
      )}
    </div>
  );
}

/** Log an incident from the manager app (slice L2.17); Lira's card runs the same spec. */
export default function Page({ searchParams }: PageProps<"/app/incidents/new">) {
  return (
    <RouteGate href={HREF}>
      <NewIncidentPage searchParams={searchParams} />
    </RouteGate>
  );
}
