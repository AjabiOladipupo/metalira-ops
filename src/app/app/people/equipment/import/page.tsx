import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { EQUIPMENT_COLUMNS, EQUIPMENT_FILE_ROWS } from "@/lib/equipment";
import { loadEquipmentKinds } from "@/server/people/equipment-data";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../../_shell/slots";
import { EquipmentFileForm } from "./file-form";

export const metadata: Metadata = { title: "Import equipment" };

/** People > Equipment > Import (slice 2.4): the first load, checked before anything is saved. */
async function ImportEquipment() {
  const ctx = await peoplePageContext();
  const kinds = (await loadEquipmentKinds(ctx.supabase, ctx.organisationId)).filter(
    (k) => !k.archived,
  );
  return (
    <>
      <PageHeader
        back={{ href: "/app/people/equipment", label: "Equipment" }}
        eyebrow="People"
        title="Import equipment"
        description={`For the first load. Up to ${EQUIPMENT_FILE_ROWS} rows a file.`}
        actions={
          <Button asChild variant="outline" className="h-10 rounded-lg">
            <a href="/app/people/equipment/import/template" download>
              Download template (.csv)
            </a>
          </Button>
        }
      />
      <ol className="m-0 max-w-[70ch] list-decimal space-y-1 pl-5 text-sm">
        <li>
          One row for each thing. Columns: {EQUIPMENT_COLUMNS.map((c) => c.header).join(", ")}. Only
          Kind is always needed.
        </li>
        <li>
          Kind is one of yours: {kinds.map((k) => k.name).join(", ") || "none yet, add them first"}.
        </li>
        <li>
          Put a staff ID if somebody has it, or the name of the place it is kept. Leave both empty
          if it isn&apos;t given out.
        </li>
        <li>
          For things in numbers, such as shirts, give a name, one row for each person, and how many.
        </li>
      </ol>
      <EquipmentFileForm />
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/people/equipment/import">
      <ImportEquipment />
    </RouteGate>
  );
}
