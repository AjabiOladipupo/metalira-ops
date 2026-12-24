import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { Illustration } from "@/components/illustration";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { loadOwnFields } from "@/server/people/own-fields";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../_shell/slots";
import { OwnFieldFileForm } from "./file-form";

export const metadata: Metadata = { title: "Fill in your own fields" };

/**
 * Fill in the company's own fields for people already in the app, from a file (slice 2.5). Matched by
 * exact staff ID; every other column is ignored. Shows what changes for whom before anything is saved.
 */
async function FillIn() {
  const ctx = await peoplePageContext();
  const fields = await loadOwnFields(ctx.supabase, ctx.organisationId);
  return (
    <>
      <PageHeader
        back={{ href: "/app/people", label: "People" }}
        eyebrow="People"
        title="Fill in your own fields"
        description="For people already in the app. Only your own fields change: names, pay, bank and every other column are ignored."
      />
      {fields.length === 0 ? (
        <EmptyState
          illustration={<Illustration name="import-people" size="empty" decorative />}
          message="You have no fields of your own yet. Add one first, for example Uniform size."
          action={
            <Button asChild className="h-11 rounded-lg px-5">
              <Link href="/app/settings/own-fields">Add a field</Link>
            </Button>
          }
          help="own-fields"
        />
      ) : (
        <>
          <ol className="m-0 max-w-[70ch] list-decimal space-y-1 pl-5 text-sm">
            <li>
              On <Link href="/app/people">People</Link>, tick the people and choose Export CSV. The
              file has their staff ID and your own fields.
            </li>
            <li>
              Fill in the columns: {fields.map((f) => f.name).join(", ")}. An empty cell changes
              nothing.
            </li>
            <li>Choose the file here, check what changes, then save.</li>
          </ol>
          <OwnFieldFileForm />
        </>
      )}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/people/own-fields">
      <FillIn />
    </RouteGate>
  );
}
