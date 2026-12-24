import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { departmentOptions } from "@/lib/departments";
import { peoplePageContext } from "@/server/people/page-context";
import { loadDepartments } from "@/server/people/people-data";
import { loadDocumentTypes } from "@/server/people/staff-documents-data";

import { RouteGate } from "../../_shell/slots";
import { DocumentTypeCard, DocumentTypeForm } from "./type-form";

export const metadata: Metadata = { title: "Document types" };

/** Settings > Document types (slice 2.1): owner, super admin and HR, who are the ones that open every file. */
async function DocumentTypes() {
  const ctx = await peoplePageContext();
  const [types, tree] = await Promise.all([
    loadDocumentTypes(ctx.supabase, ctx.organisationId),
    loadDepartments(ctx.supabase, ctx.organisationId),
  ]);
  const departments = departmentOptions(tree);
  const active = types.filter((t) => !t.archived && !t.forLetters);
  const signedLetters = types.some((t) => t.forLetters);
  const archived = types.filter((t) => t.archived);
  return (
    <>
      <PageHeader
        back={{ href: "/app/settings", label: "Settings" }}
        eyebrow="Settings"
        title="Document types"
        description="The papers you keep about each person. Making one stricter closes its files at once."
      />
      {active.length === 0 ? (
        <EmptyState
          message="No document types yet. Add the first below."
          action={
            <Button asChild className="h-11 rounded-lg px-5">
              <Link href="#add-type">Add a type</Link>
            </Button>
          }
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {active.map((t) => (
            <DocumentTypeCard key={t.id} type={t} departments={departments} />
          ))}
        </ul>
      )}
      {signedLetters ? (
        <p className="m-0 max-w-2xl text-sm text-fg-muted">
          Letters signed in the app are filed under <strong>Signed letters</strong>, for the owner,
          super admins, HR and the person only. The app keeps that type, so it can&apos;t be
          changed.
        </p>
      ) : null}
      <p className="m-0 max-w-2xl text-sm text-fg-muted">
        Licences and training stay in <Link href="/app/settings/certificates">Certificates</Link>,
        because rotas read them. Keep only papers you need: details about health, religion or a
        family need a good reason.
      </p>
      <section aria-labelledby="add-type" className="flex flex-col gap-4 border-t border-line pt-6">
        <h2 id="add-type" className="m-0 scroll-mt-24 type-h3">
          Add a type
        </h2>
        <DocumentTypeForm departments={departments} />
      </section>
      {archived.length > 0 ? (
        <details className="border-t border-line pt-4">
          <summary className="cursor-pointer py-3 text-sm font-medium text-fg-muted">
            Archived · {archived.length}
          </summary>
          <ul className="m-0 mt-2 flex list-none flex-col gap-3 p-0">
            {archived.map((t) => (
              <DocumentTypeCard key={t.id} type={t} departments={departments} />
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/settings/document-types">
      <DocumentTypes />
    </RouteGate>
  );
}
