import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { hasAnyPack } from "@/lib/access";
import { EQUIPMENT_VALUE_SETTERS } from "@/lib/equipment";
import { pageSay } from "@/server/identity/company-words";
import { loadEquipmentKinds } from "@/server/people/equipment-data";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../../_shell/slots";
import { EquipmentItemForm } from "../item-form";

export const metadata: Metadata = { title: "Add equipment" };

/** People > Equipment > Add (slice 2.4). */
async function AddEquipment() {
  const [ctx, say] = await Promise.all([peoplePageContext(), pageSay()]);
  const kinds = (await loadEquipmentKinds(ctx.supabase, ctx.organisationId)).filter(
    (k) => !k.archived,
  );
  return (
    <>
      <PageHeader
        back={{ href: "/app/people/equipment", label: "Equipment" }}
        eyebrow="People"
        title="Add equipment"
        description={say(
          "Something your stores already sent to {a site} can be added too: the stores and their costs don't change.",
        )}
      />
      {kinds.length === 0 ? (
        <EmptyState
          message="You have no kinds in use. Add one first, such as Laptop or Till key."
          action={
            <Button asChild className="h-11 rounded-lg px-5">
              <Link href="/app/settings/equipment-kinds">Add a kind</Link>
            </Button>
          }
        />
      ) : (
        <>
          <EquipmentItemForm
            kinds={kinds}
            value={hasAnyPack(ctx.access, EQUIPMENT_VALUE_SETTERS) ? "" : undefined}
          />
          <p className="m-0 max-w-2xl text-sm text-fg-muted">
            A kind missing? <Link href="/app/settings/equipment-kinds">Equipment kinds</Link>. Many
            to add? <Link href="/app/people/equipment/import">Import a file</Link>.
          </p>
        </>
      )}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/people/equipment/new">
      <AddEquipment />
    </RouteGate>
  );
}
