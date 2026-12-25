import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { departmentOptions } from "@/lib/departments";
import { siteLabel } from "@/lib/office-sites";
import { groupRuleLines } from "@/lib/people-groups";
import { pageSay } from "@/server/identity/company-words";
import { groupWorkerIds, groupLetterFollows, loadGroups } from "@/server/people/groups";
import { peoplePageContext } from "@/server/people/page-context";
import { loadDepartments, loadPeopleDirectory } from "@/server/people/people-data";

import { RouteGate } from "../../_shell/slots";
import { DeleteGroup, GroupForm } from "./group-forms";

export const metadata: Metadata = { title: "Groups" };

const LIST = "/app/people/groups";
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";

/** Saved groups (slice 4.3a): each a rule, so it keeps itself up to date. */
async function Groups({
  searchParams,
}: {
  searchParams: PageProps<"/app/people/groups">["searchParams"];
}) {
  const [query, ctx, say] = await Promise.all([searchParams, peoplePageContext(), pageSay()]);
  const [groups, departments, sites, directory] = await Promise.all([
    loadGroups(ctx.supabase, ctx.organisationId),
    loadDepartments(ctx.supabase, ctx.organisationId),
    ctx.supabase
      .from("sites")
      .select("id, name, kind, status")
      .eq("organisation_id", ctx.organisationId)
      .eq("is_placeholder", false)
      .order("name")
      .limit(1000),
    loadPeopleDirectory(ctx.supabase, ctx.organisationId, ctx.today, {}, ctx.access),
  ]);
  if (sites.error) throw new Error(`Could not read places (${sites.error.code})`);
  const counts = await Promise.all(
    groups.map(async (g) => (await groupWorkerIds(ctx.supabase, ctx.organisationId, g.id)).length),
  );
  const siteNames = new Map(sites.data.map((s) => [s.id, siteLabel(s, true)]));
  const departmentList = departmentOptions(departments);
  const editId = first(query.edit);
  const editing = groups.find((g) => g.id === editId) ?? null;
  const formOpen = editing !== null || first(query.new) === "1" || groups.length === 0;
  const names = {
    site: say("{Site}"),
    sites: siteNames,
    departments: new Map(departmentList.map((d) => [d.value, d.label])),
  };
  // Titles in use, and any this group already has that nobody holds now.
  const titles = [
    ...new Set([
      ...directory.filterOptions.jobTitles.map((o) => o.value),
      ...(editing?.jobTitles ?? []),
    ]),
  ].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
  const followed = await Promise.all(
    groups.map((g) => groupLetterFollows(ctx.supabase, ctx.organisationId, g.id)),
  );
  const form = (
    <GroupForm
      key={editing?.id ?? "new"}
      group={editing}
      letterFollows={
        editing ? followed[groups.findIndex((g) => g.id === editing.id)] === true : false
      }
      sites={sites.data
        .filter((s) => s.status !== "archived" || editing?.siteIds.includes(s.id))
        .map((s) => ({ value: s.id, label: siteNames.get(s.id) ?? s.name }))}
      departments={departmentList}
      jobTitles={titles.map((t) => ({ value: t, label: t }))}
    />
  );

  return (
    <>
      <PageHeader
        back={{ href: "/app/people", label: say("{Employees}") }}
        eyebrow="People"
        title="Groups"
        description="A group is a rule, so it keeps itself up to date. It changes nothing about pay, clock-in or what anyone can see."
        actions={
          groups.length > 0 && !formOpen ? (
            <Button asChild className="h-10 rounded-lg">
              <Link href={`${LIST}?new=1`}>New group</Link>
            </Button>
          ) : undefined
        }
      />
      {groups.length === 0 && first(query.new) !== "1" ? (
        <EmptyState
          message={say("No groups yet. Save one to find the same {employees} again.")}
          action={
            <Button asChild className="h-11 rounded-lg px-5">
              <Link href={`${LIST}?new=1`}>Make a group</Link>
            </Button>
          }
        />
      ) : (
        <>
          {formOpen ? form : null}
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {groups.map((g, i) => (
              <li
                key={g.id}
                className="flex flex-col gap-2 rounded-xl border border-line p-4"
                data-testid="people-group"
              >
                <h2 className="m-0 type-h3 break-words">{g.name}</h2>
                <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-sm text-fg-muted">
                  {groupRuleLines(g, names).map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
                <div className="flex flex-wrap items-center gap-2">
                  <Button asChild variant="outline" className="h-11 rounded-lg">
                    <Link href={`/app/people?group=${g.id}`}>
                      {counts[i]!.toLocaleString("en-NG")}{" "}
                      {counts[i] === 1 ? say("{employee}") : say("{employees}")}
                    </Link>
                  </Button>
                  <Button asChild variant="ghost" className="h-11 rounded-lg">
                    <Link href={`${LIST}?edit=${g.id}`} aria-label={`Change ${g.name}`}>
                      Change
                    </Link>
                  </Button>
                  <DeleteGroup id={g.id} name={g.name} letterFollows={followed[i] === true} />
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/app/people/groups">) {
  return (
    <RouteGate href={LIST}>
      <Groups searchParams={searchParams} />
    </RouteGate>
  );
}
