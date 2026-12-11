import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { EmptyState } from "@/components/empty-state";
import { KpiTile } from "@/components/kpi-tile";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { formatDate, lagosToday } from "@/lib/dates";
import { findNavItem } from "@/lib/nav";
import {
  PROJECT_KIND_LABELS,
  PROJECT_RUNNERS,
  PROJECT_STATUSES,
  PROJECT_STATUS_LABELS,
  PROJECT_STATUS_TONES,
  isProjectOverdue,
  isProjectStatus,
  projectCounts,
} from "@/lib/projects";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import {
  loadMemberCounts,
  loadProjectChoices,
  loadProjectPeople,
  loadProjects,
} from "@/server/projects/projects";

import { RouteGate } from "../_shell/slots";
import { ProjectForm } from "./_components/project-forms";

export const metadata: Metadata = { title: "Projects" };

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

const count = (n: number) => n.toLocaleString("en-NG");

/**
 * Projects (slice 8.0; docs/PHASE_8.md "What 8.0 built"): every project in the company, physical
 * or digital, for a client or internal, with counts and a status filter. Runners (owner, super
 * admin, admin, operations manager, the Projects pack) add one; Finance reads.
 */
async function Projects({
  searchParams,
}: {
  searchParams: PageProps<"/app/projects">["searchParams"];
}) {
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const canRun = hasAnyPack(access, PROJECT_RUNNERS);
  const supabase = await createServerSupabase();
  const today = lagosToday();
  const query = await searchParams;
  const rawStatus = first(query.status);
  const statusFilter = isProjectStatus(rawStatus) ? rawStatus : null;

  const [projects, memberCounts, choices, people] = await Promise.all([
    loadProjects(supabase, organisationId),
    loadMemberCounts(supabase, organisationId),
    loadProjectChoices(supabase, organisationId),
    loadProjectPeople(supabase, organisationId),
  ]);
  const personName = new Map(people.map((p) => [p.membershipId, p.name]));
  const counts = projectCounts(projects, today);
  const shown = statusFilter ? projects.filter((p) => p.status === statusFilter) : projects;

  return (
    <>
      <PageHeader
        eyebrow="Business"
        title="Projects"
        description={`${count(counts.open)} open of ${count(counts.total)} ${counts.total === 1 ? "project" : "projects"}`}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild size="sm" variant="outline">
              <Link href="/app/my-tasks">My tasks</Link>
            </Button>
            {canRun && projects.length > 0 ? (
              <Button asChild size="sm">
                <a href="#add-project">Add project</a>
              </Button>
            ) : null}
          </div>
        }
      />

      {projects.length === 0 ? (
        <EmptyState message={findNavItem("/app/projects").empty} />
      ) : (
        <>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-3">
            <KpiTile label="Projects" value={count(counts.total)} variant="filled" />
            <KpiTile label="Open" value={count(counts.open)} variant="filled" />
            <KpiTile label="Past target date" value={count(counts.overdue)} variant="filled" />
            <KpiTile label="Done" value={count(counts.done)} variant="filled" />
          </div>

          <form
            method="get"
            action="/app/projects"
            aria-label="Filter projects"
            className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] items-end gap-3"
          >
            <label className="flex flex-col gap-1.5 text-[13px] font-medium">
              Status
              <select
                name="status"
                defaultValue={statusFilter ?? ""}
                className="h-11 rounded-lg border border-line bg-background px-3 text-[15px]"
              >
                <option value="">Any</option>
                {PROJECT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {PROJECT_STATUS_LABELS[s]}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="outline">
                Show
              </Button>
              {statusFilter ? (
                <Button asChild variant="ghost">
                  <Link href="/app/projects">Clear filter</Link>
                </Button>
              ) : null}
            </div>
          </form>

          <section aria-labelledby="project-list" className="flex flex-col gap-3">
            <h2 id="project-list" className="m-0 type-h3">
              {count(shown.length)} {shown.length === 1 ? "project" : "projects"}
            </h2>
            {shown.length === 0 ? (
              <EmptyState message="No projects with this status." />
            ) : (
              <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="project-list">
                {shown.map((p) => {
                  const members = memberCounts.get(p.id) ?? 0;
                  return (
                    <li
                      key={p.id}
                      className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 rounded-xl border border-line px-4 py-3"
                      data-testid="project-row"
                    >
                      <div className="flex min-w-0 flex-col gap-1">
                        <Link href={`/app/projects/${p.id}`} className="font-semibold break-words">
                          {p.name}
                        </Link>
                        <span className="text-sm text-fg-muted">
                          {p.projectType === "internal"
                            ? "Internal"
                            : (choices.names.get(p.clientId ?? "") ?? "Client")}
                          {` · ${PROJECT_KIND_LABELS[p.kind]}`}
                          {p.siteId ? ` · ${choices.names.get(p.siteId) ?? "Site"}` : ""}
                        </span>
                        <span className="text-sm text-fg-muted">
                          {p.managerMembershipId
                            ? `Manager: ${personName.get(p.managerMembershipId) ?? "A team member"}`
                            : "No manager"}
                          {` · ${members} ${members === 1 ? "member" : "members"}`}
                          {p.targetDate ? ` · Target ${formatDate(p.targetDate)}` : ""}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Status tone={PROJECT_STATUS_TONES[p.status]}>
                          {PROJECT_STATUS_LABELS[p.status]}
                        </Status>
                        {isProjectOverdue(p, today) ? (
                          <Status tone="action">Past target date</Status>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}

      {canRun ? (
        <section
          id="add-project"
          aria-labelledby="add-project-title"
          className="flex flex-col gap-3"
        >
          <h2 id="add-project-title" className="m-0 type-h3">
            Add a project
          </h2>
          <ProjectForm
            clients={choices.clients}
            contracts={choices.contracts}
            sites={choices.sites}
            people={people
              .filter((p) => p.runsProjects)
              .map((p) => ({ value: p.membershipId, label: p.name }))}
          />
        </section>
      ) : null}
    </>
  );
}

export default function Page(props: PageProps<"/app/projects">) {
  return (
    <RouteGate href="/app/projects">
      <Projects searchParams={props.searchParams} />
    </RouteGate>
  );
}
