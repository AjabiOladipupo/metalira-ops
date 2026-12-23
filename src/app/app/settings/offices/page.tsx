import { pageSay, titleInWords } from "@/server/identity/company-words";

import { PageHeader } from "@/components/page-header";
import { billingOff, hasOnlyPacks } from "@/lib/access";
import { countPeopleAtSites, listOffices } from "@/server/sites/sites-data";

import { RouteGate } from "../../_shell/slots";
import { clientsPageContext } from "../../clients/_components/context";
import { OfficesCard } from "../company/_components/offices-card";

export const generateMetadata = titleInWords("Your {offices}");

/**
 * The company's own offices (slice 6.11) for the roles that edit sites: owner, admin and
 * ops_manager; HR opens them for their posts (slice HO.2). The same card as Settings > Company details > Head office, reached from Clients, since
 * Settings is closed to ops managers.
 */
async function Offices() {
  const say = await pageSay();
  const ctx = await clientsPageContext();
  const billing = !billingOff(ctx.access);
  const offices = await listOffices(ctx.supabase, ctx.organisationId);
  const mapped = await countPeopleAtSites(
    ctx.supabase,
    ctx.organisationId,
    offices.map((o) => o.id),
    ctx.today,
  );
  return (
    <>
      <PageHeader
        back={
          hasOnlyPacks(ctx.access, ["hr"]) || !billing
            ? { href: "/app/roster", label: "Rota" }
            : { href: "/app/clients", label: "Clients" }
        }
        eyebrow="Settings"
        title={say("Your {offices}")}
        description={
          billing
            ? say(
                "Where {staff} who don't work at a client's site are mapped. They clock in here, and their pay is overhead, never a client's labour cost.",
              )
            : say(
                "Your {branches and offices}. Map people to one, add posts and they clock in here.",
              )
        }
      />
      <OfficesCard offices={offices} mapped={mapped} canEdit={ctx.canEdit} />
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/settings/offices">
      <Offices />
    </RouteGate>
  );
}
