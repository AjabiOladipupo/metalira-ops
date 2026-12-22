import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Status, StatusDot } from "@/components/status";
import { Button } from "@/components/ui/button";
import { billingOff, hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { formatDate, lagosToday } from "@/lib/dates";
import {
  PROJECT_FILTERS,
  PROJECT_FILTER_LABELS,
  PROJECT_RUNNERS,
  PROJECT_STATUS_LABELS,
  PROJECT_STATUS_TONES,
  initialsOf,
  isProjectOverdue,
  nextDueTask,
  projectFilterOf,
  projectMatches,
  taskProgress,
} from "@/lib/projects";
import { cn } from "@/lib/utils";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { PhotoFace } from "@/components/profile-photo";
import { loadPeoplePhotos } from "@/server/people/profile-photos";
import { loadProjectChoices, loadProjectPeople, loadProjects } from "@/server/projects/projects";
import {
  loadMyMembershipId,
  loadMyProjectIds,
  loadProjectTaskStats,
} from "@/server/projects/simple";

import { RouteGate } from "../_shell/slots";

export const metadata: Metadata = { title: "Projects" };

const count = (n: number) => n.toLocaleString("en-NG");

const COLUMNS = "lg:grid-cols-[minmax(0,2fr)_minmax(0,1.3fr)_minmax(0,1fr)_4.5rem_minmax(0,1fr)]";

/**
 * Projects (slice 8.0; slice PJ.S, docs/PHASE_8.md "What PJ.S built"): one list with the name,
 * client, progress ("7 of 12 done"), the next due date, the manager and the status, quick filters
 * (All, Active, Mine, Overdue) and one "New project" button. Runners add projects; Finance reads.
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
  // Slice 12.0: with Clients and billing off, projects are the company's own.
  const billing = !billingOff(access);
  const supabase = await createServerSupabase();
  const today = lagosToday();
  const query = await searchParams;
  const filter = projectFilterOf(Array.isArray(query.show) ? query.show[0] : query.show);

  const [projects, choices, people, stats, myMembership] = await Promise.all([
    loadProjects(supabase, organisationId),
    loadProjectChoices(supabase, organisationId),
    loadProjectPeople(supabase, organisationId),
    loadProjectTaskStats(supabase, organisationId),
    loadMyMembershipId(supabase, organisationId, session.user.id),
  ]);
  const memberOf = await loadMyProjectIds(supabase, organisationId, myMembership);
  const personName = new Map(people.map((p) => [p.membershipId, p.name]));
  const me = { membershipId: myMembership, memberOf, today };
  const shown = projects.filter((p) => projectMatches(filter, p, stats.get(p.id) ?? [], me));
  const photos = await loadPeoplePhotos(supabase, organisationId, {
    membershipIds: shown.flatMap((p) => p.managerMembershipId ?? []),
  });
  const open = projects.filter(
    (p) => p.status === "planning" || p.status === "active" || p.status === "on_hold",
  ).length;

  return (
    <>
      <PageHeader
        eyebrow={billing ? "Clients and billing" : "Projects"}
        title="Projects"
        description={
          projects.length === 0
            ? billing
              ? "Plan work for a client or for the company, as tasks and stages."
              : "Plan the company's own work, as tasks and stages."
            : `${count(open)} open of ${count(projects.length)} ${projects.length === 1 ? "project" : "projects"}`
        }
        actions={
          canRun ? (
            <Button asChild className="h-11 rounded-lg px-5">
              <Link href="/app/projects/new" data-testid="new-project">
                New project
              </Link>
            </Button>
          ) : null
        }
      />

      {projects.length === 0 ? (
        <EmptyState
          message={
            canRun
              ? billing
                ? "No projects yet. Start one with a name and a client."
                : "No projects yet. Start one with a name."
              : "No projects yet. Ask an owner or an operations manager to start one."
          }
          action={
            canRun ? (
              <Button asChild className="h-11 rounded-lg px-5">
                <Link href="/app/projects/new">Start a project</Link>
              </Button>
            ) : undefined
          }
          noAction="Roles that may not run projects are told who can."
          help="project-tasks"
        />
      ) : (
        <>
          <nav aria-label="Show projects" className="flex flex-wrap items-center gap-2">
            {PROJECT_FILTERS.map((f) => (
              <Link
                key={f}
                href={f === "all" ? "/app/projects" : `/app/projects?show=${f}`}
                aria-current={f === filter ? "true" : undefined}
                className={cn(
                  "inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium no-underline",
                  f === filter
                    ? "border-signal bg-signal/10 text-foreground hover:text-foreground"
                    : "border-line text-foreground hover:bg-surface hover:text-foreground",
                )}
                data-testid={`project-filter-${f}`}
              >
                {PROJECT_FILTER_LABELS[f]}
              </Link>
            ))}
            <Link
              href="/app/my-tasks"
              className="ml-auto inline-flex min-h-11 items-center text-sm"
            >
              My tasks
            </Link>
          </nav>

          <section
            aria-label={`${count(shown.length)} ${shown.length === 1 ? "project" : "projects"}`}
            className="overflow-hidden rounded-xl border border-line bg-background shadow-[var(--shadow-card)]"
          >
            <div
              className={cn(
                "hidden gap-4 border-b border-line px-4 py-2 type-label text-fg-muted lg:grid",
                COLUMNS,
              )}
              aria-hidden
            >
              <span>Project</span>
              <span>Progress</span>
              <span>Next due</span>
              <span>Manager</span>
              <span>Status</span>
            </div>
            {shown.length === 0 ? (
              <p className="m-0 px-4 py-6 text-sm text-fg-muted">
                No projects here. Choose All to see every project.
              </p>
            ) : (
              <ul className="m-0 flex list-none flex-col p-0" data-testid="project-list">
                {shown.map((p) => {
                  const tasks = stats.get(p.id) ?? [];
                  const progress = taskProgress(tasks);
                  const next = nextDueTask(tasks);
                  const manager = p.managerMembershipId
                    ? (personName.get(p.managerMembershipId) ?? "A team member")
                    : null;
                  const managerPhoto = p.managerMembershipId
                    ? photos.members.get(p.managerMembershipId)
                    : undefined;
                  const client =
                    p.projectType === "internal"
                      ? "Internal"
                      : (choices.names.get(p.clientId ?? "") ??
                        (billing ? "Client" : "Kept from before"));
                  const nextOverdue = next?.dueDate ? next.dueDate < today : false;
                  return (
                    <li
                      key={p.id}
                      className={cn(
                        "flex flex-col gap-1.5 border-b border-line px-4 py-3 last:border-b-0 hover:bg-surface/60 lg:grid lg:items-center lg:gap-4",
                        COLUMNS,
                      )}
                      data-testid="project-row"
                    >
                      <div className="flex min-w-0 flex-col">
                        <Link
                          href={`/app/projects/${p.id}`}
                          className="font-semibold break-words text-foreground no-underline hover:text-signal"
                        >
                          {p.name}
                        </Link>
                        <span className="text-sm text-fg-muted">{client}</span>
                      </div>
                      {/* On a phone the rest is one row under the name; on a computer, columns. */}
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 lg:contents">
                        <div
                          className="flex min-w-0 items-center gap-2 lg:flex-col lg:items-start lg:gap-1"
                          data-testid="project-progress"
                        >
                          <span className="text-sm tabular-nums">{progress.label}</span>
                          <span
                            className="h-1.5 w-12 overflow-hidden rounded-full bg-surface lg:w-full lg:max-w-48"
                            role="img"
                            aria-label={`${progress.percent}% of tasks done`}
                          >
                            <span
                              className="block h-full rounded-full bg-foreground"
                              style={{ width: `${progress.percent}%` }}
                            />
                          </span>
                        </div>
                        <span className="text-sm">
                          {next?.dueDate ? (
                            <span className="inline-flex items-center gap-1.5">
                              {nextOverdue ? (
                                <>
                                  <StatusDot tone="action" />
                                  <span className="font-semibold">Overdue</span>
                                </>
                              ) : (
                                <span className="text-fg-muted lg:hidden">Due</span>
                              )}
                              {formatDate(next.dueDate)}
                            </span>
                          ) : (
                            <span className="text-fg-muted">No dates</span>
                          )}
                        </span>
                        <span
                          className="inline-flex size-8 items-center justify-center rounded-full border border-line bg-surface text-[11px] font-semibold"
                          title={manager ? `Manager: ${manager}` : "No manager"}
                          aria-label={manager ? `Manager: ${manager}` : "No manager"}
                        >
                          {managerPhoto ? (
                            <PhotoFace src={managerPhoto} size={30} />
                          ) : manager ? (
                            initialsOf(manager)
                          ) : (
                            ""
                          )}
                        </span>
                        <span className="flex flex-wrap gap-x-3">
                          <Status tone={PROJECT_STATUS_TONES[p.status]}>
                            {PROJECT_STATUS_LABELS[p.status]}
                          </Status>
                          {isProjectOverdue(p, today) ? (
                            <Status tone="action">Past end date</Status>
                          ) : null}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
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
