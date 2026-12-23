import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { isNoFixedSite } from "@/lib/no-fixed-site";
import { pageSay } from "@/server/identity/company-words";
import { readAllPages } from "@/server/supabase/read-all";

import { clientsPageContext, type ClientsPageContext } from "../../clients/_components/context";
import { RouteGate } from "../../_shell/slots";
import { StartRotaForm, type StartClient } from "../_components/start-rota-form";

export const metadata: Metadata = { title: "Start a client's rota" };

async function loadStartClients(ctx: ClientsPageContext): Promise<StartClient[]> {
  const [clients, sites] = await Promise.all([
    readAllPages(
      (after, limit) => {
        let q = ctx.supabase
          .from("clients")
          .select("id, name")
          .eq("organisation_id", ctx.organisationId)
          .eq("status", "active");
        if (after !== null) q = q.gt("id", after);
        return q.order("id").limit(limit);
      },
      (r) => r.id,
    ),
    readAllPages(
      (after, limit) => {
        let q = ctx.supabase
          .from("sites")
          .select("id, name, client_id, geofence_set_at")
          .eq("organisation_id", ctx.organisationId)
          .eq("kind", "client")
          .eq("status", "active");
        if (after !== null) q = q.gt("id", after);
        return q.order("id").limit(limit);
      },
      (r) => r.id,
    ),
  ]);
  if (clients.error) throw new Error(`Could not read clients (${clients.error.code})`);
  if (sites.error) throw new Error(`Could not read sites (${sites.error.code})`);
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, "en");
  return clients.data
    .map((c) => ({
      id: c.id,
      name: c.name,
      sites: sites.data
        .filter((s) => s.client_id === c.id && !isNoFixedSite(s.name))
        .map((s) => ({ id: s.id, name: s.name, hasGeofence: s.geofence_set_at !== null }))
        .sort(byName),
    }))
    .sort(byName);
}

/** Slice 13.7: enter a site, shift times and how many people; rates can be agreed later. */
async function StartRota() {
  const ctx = await clientsPageContext();
  const say = await pageSay();
  const clients = await loadStartClients(ctx);
  return (
    <>
      <PageHeader
        back={{ href: "/app/roster", label: "Rota" }}
        title="Start a client's rota"
        description={say(
          "Say where, when and how many people. You can agree the rates later: {workers} are paid as usual meanwhile.",
        )}
      />
      {clients.length === 0 ? (
        <EmptyState
          message={say("Add the client first, with the {site} where the work is.")}
          action={
            <Button asChild className="h-11 px-5">
              <Link href="/app/clients/new">Add a client</Link>
            </Button>
          }
          help="publish-a-roster"
        />
      ) : (
        <StartRotaForm clients={clients} today={ctx.today} />
      )}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/roster/start">
      <StartRota />
    </RouteGate>
  );
}
