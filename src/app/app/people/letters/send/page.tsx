import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { canAccessHref } from "@/lib/nav";
import { hasAnyPack } from "@/lib/access";
import { departmentOptions } from "@/lib/departments";
import { LETTER_KEEPERS, TO_WRITE } from "@/lib/letters";
import { groupWorkerIds, loadGroups } from "@/server/people/groups";
import { loadLetterFacts, loadLetterTemplates } from "@/server/people/letters-data";
import { peoplePageContext } from "@/server/people/page-context";
import { loadDepartments } from "@/server/people/people-data";
import { loadLetterPeople } from "@/server/people/letter-people";
import { listOffices } from "@/server/sites/sites-data";

import { RouteGate } from "../../../_shell/slots";
import { SendLetterForm } from "./send-form";

export const metadata: Metadata = { title: "Send a letter" };

const LIST = "/app/people/letters";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";

/** Send a letter (slice 2.2a): which, to whom, then one real person's letter to look at before it goes. */
async function SendLetter({
  searchParams,
}: {
  searchParams: PageProps<"/app/people/letters/send">["searchParams"];
}) {
  const [query, ctx] = await Promise.all([searchParams, peoplePageContext()]);
  const keeper = hasAnyPack(ctx.access, LETTER_KEEPERS);
  const templates = (await loadLetterTemplates(ctx.supabase, ctx.organisationId)).filter(
    (t) =>
      !t.archived && !TO_WRITE.test(t.body) && (keeper || (t.kind === "confirm" && !t.isPrivate)),
  );
  const header = (
    <PageHeader
      back={{ href: LIST, label: "Letters" }}
      eyebrow="Letters"
      title="Send a letter"
      description="You see one person's letter filled in before anything goes."
    />
  );
  if (templates.length === 0) {
    return (
      <>
        {header}
        <EmptyState
          message={
            keeper
              ? "No letter is ready to send. Write one first."
              : "No policy is ready to send. HR writes them; letters to sign are HR's to send."
          }
          action={
            canAccessHref(ctx.access, "/app/settings/letter-templates") ? (
              <Button asChild className="h-11 rounded-lg px-5">
                <Link href="/app/settings/letter-templates">Write a letter</Link>
              </Button>
            ) : undefined
          }
          noAction="Only the owner, super admins and HR write letters."
        />
      </>
    );
  }
  const wanted = first(query.letter);
  const chosen = first(query.people)
    .split(",")
    .filter((id) => UUID.test(id))
    .slice(0, 500);
  const replacesId = UUID.test(first(query.replaces)) ? first(query.replaces) : "";
  const groups = await loadGroups(ctx.supabase, ctx.organisationId);
  const [people, tree, offices, replaced, members] = await Promise.all([
    loadLetterPeople(ctx.supabase, ctx.organisationId),
    loadDepartments(ctx.supabase, ctx.organisationId),
    listOffices(ctx.supabase, ctx.organisationId),
    replacesId ? loadLetterFacts(ctx.supabase, ctx.organisationId, replacesId) : null,
    Promise.all(groups.map((g) => groupWorkerIds(ctx.supabase, ctx.organisationId, g.id))),
  ]);
  return (
    <>
      {header}
      <SendLetterForm
        templates={templates.map((t) => ({
          id: t.id,
          name: t.name,
          kind: t.kind,
          isPrivate: t.isPrivate,
        }))}
        startWith={templates.some((t) => t.id === wanted) ? wanted : ""}
        people={people}
        chosen={chosen.filter((id) => people.some((p) => p.id === id))}
        departments={departmentOptions(tree)}
        offices={offices.map((o) => ({ value: o.id, label: o.name }))}
        groups={groups.map((g, i) => ({ value: g.id, label: g.name, members: members[i]! }))}
        replaces={
          replaced && ["signed", "paper"].includes(replaced.status)
            ? {
                id: replaced.id,
                workerId: replaced.worker_id,
                label: `${replaced.person}'s “${replaced.name}”`,
              }
            : null
        }
      />
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/app/people/letters/send">) {
  return (
    <RouteGate href={LIST}>
      <SendLetter searchParams={searchParams} />
    </RouteGate>
  );
}
