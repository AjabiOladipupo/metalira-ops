import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { CHECKLIST_KINDS, CHECKLIST_KIND_LABELS, MAX_CHECKLISTS } from "@/lib/checklists";
import { departmentOptions } from "@/lib/departments";
import { pageSay } from "@/server/identity/company-words";
import { getStaffParts } from "@/server/identity/staff-parts";
import { loadChecklistSettings } from "@/server/people/checklists-data";
import { peoplePageContext } from "@/server/people/page-context";
import { loadDepartments } from "@/server/people/people-data";
import { loadDocumentTypes } from "@/server/people/staff-documents-data";

import { RouteGate } from "../../_shell/slots";
import { NewTemplate, TemplateCard, type TemplateChoices } from "./template-form";

export const metadata: Metadata = { title: "Checklists" };

/** Settings > Checklists (slice 2.3): what has to be done when somebody joins or leaves, by whom and when. */
async function Checklists() {
  const [ctx, say] = await Promise.all([peoplePageContext(), pageSay()]);
  const [settings, tree, parts] = await Promise.all([
    loadChecklistSettings(ctx.supabase, ctx.organisationId),
    loadDepartments(ctx.supabase, ctx.organisationId),
    getStaffParts(ctx.organisationId),
  ]);
  const types = parts.documents
    ? (await loadDocumentTypes(ctx.supabase, ctx.organisationId)).filter(
        (t) => !t.archived && !t.forLetters,
      )
    : [];
  const choices: TemplateChoices = {
    managers: settings.managers.map((m) => ({ id: m.user_id, name: m.name, checks: m.checks })),
    departments: departmentOptions(tree).map((d) => ({ value: d.value, label: d.label })),
    types: types.map((t) => ({
      id: t.id,
      name: t.name,
      restricted: t.access === "restricted" || t.access === "hr_only",
      hrOnly: t.access === "hr_only",
      managerReads: t.access === "team",
    })),
    documents: parts.documents,
    letters: parts.letters,
    equipment: parts.equipment,
  };
  const active = settings.templates.filter((t) => t.status === "active");
  const archived = settings.templates.filter((t) => t.status === "archived");
  return (
    <>
      <PageHeader
        back={{ href: "/app/settings", label: "Settings" }}
        eyebrow="Settings"
        title="Checklists"
        description="A list starts by itself when somebody joins or leaves. Changes here touch new lists only."
        actions={
          <Button asChild variant="outline">
            <Link href="/app/people/checklists">See who is joining and leaving</Link>
          </Button>
        }
      />
      {active.length === 0 ? (
        <EmptyState
          message="No lists yet, so nothing starts when somebody joins or leaves."
          action={
            <Button asChild className="h-11 rounded-lg px-5">
              <Link href="#new-list">Write the first one</Link>
            </Button>
          }
        />
      ) : (
        CHECKLIST_KINDS.map((kind) => {
          const mine = active.filter((t) => t.kind === kind);
          return (
            <section key={kind} aria-labelledby={kind} className="flex flex-col gap-3">
              <h2 id={kind} className="m-0 type-h3">
                {CHECKLIST_KIND_LABELS[kind]}
              </h2>
              {mine.length === 0 ? (
                <p className="m-0 text-sm text-fg-muted">
                  No list, so nothing starts when somebody {kind === "joiner" ? "joins" : "leaves"}.
                </p>
              ) : (
                <ul className="m-0 flex list-none flex-col gap-3 p-0">
                  {mine.map((t) => (
                    <TemplateCard key={`${t.id}-${t.version}`} template={t} choices={choices} />
                  ))}
                </ul>
              )}
            </section>
          );
        })
      )}
      <p className="m-0 max-w-2xl text-sm text-fg-muted">
        When more than one fits, the nearest department&apos;s list is used, then{" "}
        {say("the {staff|adj} category's")}, then everyone&apos;s. The two lists you start with are
        suggestions to edit, not a statement of what any law asks for.
      </p>
      <section aria-labelledby="new-list" className="flex flex-col gap-4 border-t border-line pt-6">
        <h2 id="new-list" className="m-0 scroll-mt-24 type-h3">
          Write a list
        </h2>
        {active.length >= MAX_CHECKLISTS ? (
          <p className="m-0 text-sm">
            You have {MAX_CHECKLISTS} lists. Archive one to write another.
          </p>
        ) : (
          <NewTemplate choices={choices} />
        )}
      </section>
      {archived.length > 0 ? (
        <details className="border-t border-line pt-4">
          <summary className="cursor-pointer py-3 text-sm font-medium text-fg-muted">
            Archived · {archived.length}
          </summary>
          <ul className="m-0 mt-2 flex list-none flex-col gap-3 p-0">
            {archived.map((t) => (
              <TemplateCard key={t.id} template={t} choices={choices} />
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/settings/checklists">
      <Checklists />
    </RouteGate>
  );
}
