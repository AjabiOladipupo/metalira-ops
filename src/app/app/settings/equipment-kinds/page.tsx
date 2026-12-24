import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { loadEquipmentKinds } from "@/server/people/equipment-data";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../_shell/slots";
import { KindForm, KindRow } from "./kind-form";

export const metadata: Metadata = { title: "Equipment kinds" };

/** Settings > Equipment kinds (slice 2.4): what a company hands out, one by one or in numbers. */
async function EquipmentKinds() {
  const ctx = await peoplePageContext();
  const kinds = await loadEquipmentKinds(ctx.supabase, ctx.organisationId);
  const active = kinds.filter((k) => !k.archived);
  const archived = kinds.filter((k) => k.archived);
  return (
    <>
      <PageHeader
        back={{ href: "/app/settings", label: "Settings" }}
        eyebrow="Settings"
        title="Equipment kinds"
        description="What you hand out. The things themselves are in People, Equipment."
      />
      {active.length === 0 ? (
        <EmptyState
          message="No kinds in use. Add the first below."
          action={
            <Button asChild className="h-11 rounded-lg px-5">
              <Link href="#add-kind">Add a kind</Link>
            </Button>
          }
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="equipment-kinds">
          {active.map((k) => (
            <KindRow key={k.id} kind={k} />
          ))}
        </ul>
      )}
      <section aria-labelledby="add-kind" className="flex flex-col gap-4 border-t border-line pt-6">
        <h2 id="add-kind" className="m-0 scroll-mt-24 type-h3">
          Add a kind
        </h2>
        <KindForm />
      </section>
      {archived.length > 0 ? (
        <details className="border-t border-line pt-4">
          <summary className="cursor-pointer py-3 text-sm font-medium text-fg-muted">
            Archived · {archived.length}
          </summary>
          <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0">
            {archived.map((k) => (
              <KindRow key={k.id} kind={k} />
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/settings/equipment-kinds">
      <EquipmentKinds />
    </RouteGate>
  );
}
