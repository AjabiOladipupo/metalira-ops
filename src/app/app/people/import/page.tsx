import { pageSay, titleInWords } from "@/server/identity/company-words";

import Link from "next/link";

import { PageHeader } from "@/components/page-header";

import { RouteGate } from "../../_shell/slots";
import { ImportWorkspace } from "./_components/import-workspace";

export const generateMetadata = titleInWords("Import {employees}");

async function ImportScreen({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const say = await pageSay();
  const { batch } = await searchParams;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        back={{ href: "/app/people", label: "People" }}
        eyebrow="People"
        title={say("Import {employees}")}
        description={say("One row per {employee}, with who they report to and where they work.")}
      />
      <ImportWorkspace
        path="/app/people/import"
        batchId={typeof batch === "string" ? batch : undefined}
      />
      {/* Slice 2.5: the import adds new people; this fills in the company's own fields for the rest. */}
      <p className="m-0 text-sm text-fg-muted">
        For people already in the app,{" "}
        <Link href="/app/people/own-fields">fill in your own fields from a file</Link>.
      </p>
    </div>
  );
}

export default function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <RouteGate href="/app/people/import">
      <ImportScreen searchParams={searchParams} />
    </RouteGate>
  );
}
