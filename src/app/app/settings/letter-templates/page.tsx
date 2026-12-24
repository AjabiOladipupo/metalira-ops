import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { peoplePageContext } from "@/server/people/page-context";
import { loadLetterTemplates } from "@/server/people/letters-data";

import { RouteGate } from "../../_shell/slots";
import { NewLetterTemplate, TemplateCard } from "./template-form";

export const metadata: Metadata = { title: "Letter templates" };

/** Settings > Letter templates (slice 2.2a): owner, super admin and HR write the wording. */
async function LetterTemplates() {
  const ctx = await peoplePageContext();
  const templates = await loadLetterTemplates(ctx.supabase, ctx.organisationId);
  const active = templates.filter((t) => !t.archived);
  const archived = templates.filter((t) => t.archived);
  return (
    <>
      <PageHeader
        back={{ href: "/app/settings", label: "Settings" }}
        eyebrow="Settings"
        title="Letter templates"
        description="Write a letter once. The app fills in each person's details when you send it."
        actions={
          active.length > 0 ? (
            <Button asChild variant="outline">
              <Link href="/app/people/letters/send">Send a letter</Link>
            </Button>
          ) : undefined
        }
      />
      {active.length === 0 ? (
        <EmptyState
          message="No letters written yet. Start from an outline below, or from an empty page."
          action={
            <Button asChild className="h-11 rounded-lg px-5">
              <Link href="#new-letter">Write a letter</Link>
            </Button>
          }
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0" data-testid="letter-templates">
          {active.map((t) => (
            <TemplateCard key={`${t.id}-${t.version}`} template={t} />
          ))}
        </ul>
      )}
      <p className="m-0 max-w-2xl text-sm text-fg-muted">
        Changing the wording never changes a letter you already sent. A letter never changes
        anybody&apos;s pay either: set pay on the person&apos;s page.
      </p>
      <section
        aria-labelledby="new-letter"
        className="flex flex-col gap-4 border-t border-line pt-6"
      >
        <h2 id="new-letter" className="m-0 scroll-mt-24 type-h3">
          Write a letter
        </h2>
        <NewLetterTemplate />
      </section>
      {archived.length > 0 ? (
        <details className="border-t border-line pt-4">
          <summary className="cursor-pointer py-3 text-sm font-medium text-fg-muted">
            Archived · {archived.length}
          </summary>
          <ul className="m-0 mt-2 flex list-none flex-col gap-3 p-0">
            {archived.map((t) => (
              <TemplateCard key={t.id} template={t} />
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/settings/letter-templates">
      <LetterTemplates />
    </RouteGate>
  );
}
