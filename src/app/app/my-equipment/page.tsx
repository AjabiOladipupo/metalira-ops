import type { Metadata } from "next";

import { MyEquipmentView } from "@/app/m/(app)/me/equipment/equipment-view";
import { PageHeader } from "@/components/page-header";
import { isOwner } from "@/lib/access";
import { MY_EQUIPMENT_NAV_ITEM } from "@/lib/nav";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadMyEquipment } from "@/server/people/equipment-data";

import { RouteGate } from "../_shell/slots";
import { NotLinked } from "../my-time/not-linked";

export const metadata: Metadata = { title: "My equipment" };

const PATH = MY_EQUIPMENT_NAV_ITEM.href;

/** A linked manager's own equipment (slice 2.4), as the worker app's /m/me/equipment shows them. */
async function MyEquipmentPage() {
  const active = (await getPageSession())?.active;
  if (!active) return null;
  const header = (
    <PageHeader
      title={MY_EQUIPMENT_NAV_ITEM.label}
      description={MY_EQUIPMENT_NAV_ITEM.description}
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
  const mine = await loadMyEquipment(await createServerSupabase(), active.organisationId);
  return (
    <>
      {header}
      {mine ? (
        <div className="w-full max-w-xl">
          <MyEquipmentView mine={mine} />
        </div>
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <MyEquipmentPage />
      </div>
    </RouteGate>
  );
}
