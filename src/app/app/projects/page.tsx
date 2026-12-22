import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { FilterBar, type DashboardFilter } from "@/components/dashboard/filter-bar";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { billingOff, hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import {
  INTERNAL,
  NOBODY,
  isOpenProject,
  listedProjects,
  projectDashboard,
  statusFilterOf,
  type CompanyProjectTotals,
  type ProjectDashboard,
  type ProjectDashboardFilter,
} from "@/lib/project-dashboard";
import {
  PROJECT_RUNNERS,
  PROJECT_STATUSES,
  PROJECT_STATUS_LABELS,
  projectFilterOf,
  type ProjectTools,
} from "@/lib/projects";
import { createServerSupabase } from "@/lib/supabase/server";
import { organisationToday } from "@/server/business/contracts-data";
import { getPageSession } from "@/server/identity/session";
import { loadPeoplePhotos } from "@/server/people/profile-photos";
import {
  loadProjectClientNames,
  loadProjectPeople,
  loadProjects,
} from "@/server/projects/projects";
import { loadMyMembershipId, loadMyProjectIds, loadProjectTools } from "@/server/projects/simple";
import { loadProjectTotals, loadProjectWork } from "@/server/projects/totals";

import { canOpenPages } from "../_shell/can-open";
import { RouteGate } from "../_shell/slots";
import { ProjectList } from "./_components/project-list";
import { ProjectsBreakdown, ProjectsOverview } from "./_components/projects-overview";

export const metadata: Metadata = { title: "Projects" };

const count = (n: number) => n.toLocaleString("en-NG");

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

interface MoneyProps {
  tools: ProjectTools;
  totals: Promise<CompanyProjectTotals | null>;
  dashboardWith: (totals: CompanyProjectTotals | null) => ProjectDashboard;
}

async function OverviewWithMoney({
  totals,
  dashboardWith,
  ...overview
}: MoneyProps & Omit<React.ComponentProps<typeof ProjectsOverview>, "dashboard" | "reading">) {
  return <ProjectsOverview {...overview} dashboard={dashboardWith(await totals)} />;
}

async function BreakdownWithMoney({ tools, totals, dashboardWith }: MoneyProps) {
  const { covers, money } = dashboardWith(await totals);
  return money ? <ProjectsBreakdown money={money.projects} covers={covers} tools={tools} /> : null;
}

/**
 * Projects (slices 8.0 and PJ.S; the dashboard format from slice 13.13, docs/PHASE_13.md): filters,
 * number cards, budget against spend (Simple tools: cost so far), tasks by status, then the list and
 * each project's money part by part. Runners add projects; Finance reads.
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
  const query = await searchParams;

  // The money takes longer in a big company, so nothing else waits for it, and it fails alone.
  const totals = loadProjectTotals(supabase, organisationId).catch((error: unknown) => {
    console.error("projects dashboard: totals", errorSummary(error));
    return null;
  });
  const [today, tools, projects, clientNames, people, work, myMembership, opens] =
    await Promise.all([
      organisationToday(supabase, organisationId),
      loadProjectTools(supabase, organisationId),
      loadProjects(supabase, organisationId),
      // Slice 12.0: clients aren't named while Clients and billing is off.
      billing ? loadProjectClientNames(supabase, organisationId) : new Map<string, string>(),
      loadProjectPeople(supabase, organisationId),
      // The list stays when the figures can't be read; no figure is guessed.
      loadProjectWork(supabase, organisationId).catch((error: unknown) => {
        console.error("projects dashboard: tasks", errorSummary(error));
        return null;
      }),
      loadMyMembershipId(supabase, organisationId, session.user.id),
      canOpenPages("/app/costs"),
    ]);
  const memberOf = await loadMyProjectIds(supabase, organisationId, myMembership);
  const personName = new Map(people.map((p) => [p.membershipId, p.name]));

  // Filters only narrow: anything in the address that isn't on offer is ignored.
  const byLabel = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label);
  const managers = [...new Set(projects.flatMap((p) => p.managerMembershipId ?? []))]
    .map((value) => ({ value, label: personName.get(value) ?? "A team member" }))
    .sort(byLabel);
  if (projects.some((p) => p.managerMembershipId === null)) {
    managers.push({ value: NOBODY, label: "No manager" });
  }
  const clients = [...new Set(projects.flatMap((p) => p.clientId ?? []))]
    .flatMap((value) => {
      const label = clientNames.get(value);
      return label ? [{ value, label }] : [];
    })
    .sort(byLabel);
  if (projects.some((p) => p.projectType === "internal")) {
    clients.unshift({ value: INTERNAL, label: "Internal" });
  }
  const show = projectFilterOf(first(query.show));
  const mineOrOverdue = show === "active" ? "all" : show;
  const filter: ProjectDashboardFilter = {
    status: statusFilterOf(first(query.status), show),
    manager: managers.find((m) => m.value === first(query.manager))?.value ?? null,
    client: billing ? (clients.find((c) => c.value === first(query.client))?.value ?? null) : null,
  };
  const href = (change: Record<string, string | null>) => {
    const p = new URLSearchParams();
    if (filter.status !== "all") p.set("status", filter.status);
    if (filter.manager) p.set("manager", filter.manager);
    if (filter.client) p.set("client", filter.client);
    if (mineOrOverdue !== "all") p.set("show", mineOrOverdue);
    for (const [k, v] of Object.entries(change)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    const text = p.toString();
    return text ? `/app/projects?${text}` : "/app/projects";
  };
  const narrowed = href({}) !== "/app/projects";
  const me = { membershipId: myMembership, memberOf, today };
  const { shown, notNarrowed } = listedProjects(projects, filter, mineOrOverdue, work, me);
  const photos = await loadPeoplePhotos(supabase, organisationId, {
    membershipIds: shown.flatMap((p) => p.managerMembershipId ?? []),
  });
  const dashboardWith = (t: CompanyProjectTotals | null) =>
    projectDashboard(shown, t, work, { status: filter.status, tools, today });
  const dashboard = dashboardWith(null);
  const open = shown.filter((p) => isOpenProject(p.status)).length;

  const filters: DashboardFilter[] = [
    {
      id: "status",
      label: "Status",
      value: filter.status,
      on: filter.status !== "all",
      options: [
        { value: "all", label: "Any status", href: href({ status: null }) },
        { value: "open", label: "Open", href: href({ status: "open" }) },
        ...PROJECT_STATUSES.map((s) => ({
          value: s,
          label: PROJECT_STATUS_LABELS[s],
          href: href({ status: s }),
        })),
      ],
    },
    {
      id: "manager",
      label: "Manager",
      value: filter.manager ?? "",
      on: filter.manager !== null,
      options: [
        { value: "", label: "Any manager", href: href({ manager: null }) },
        ...managers.map((m) => ({ ...m, href: href({ manager: m.value }) })),
      ],
    },
    ...(billing
      ? [
          {
            id: "client",
            label: "Client",
            value: filter.client ?? "",
            on: filter.client !== null,
            options: [
              { value: "", label: "Any client", href: href({ client: null }) },
              ...clients.map((c) => ({ ...c, href: href({ client: c.value }) })),
            ],
          },
        ]
      : []),
    {
      id: "show",
      label: "Show",
      value: mineOrOverdue,
      on: mineOrOverdue !== "all",
      options: [
        { value: "all", label: "Everyone's projects", href: href({ show: null }) },
        { value: "mine", label: "Mine", href: href({ show: "mine" }) },
        { value: "overdue", label: "Overdue", href: href({ show: "overdue" }) },
      ],
    },
  ];
  const overview = {
    notNarrowed,
    tools,
    costsHref: opens["/app/costs"] ? "/app/costs" : null,
  };
  const n = (value: number, one: string, many: string) =>
    `${count(value)} ${value === 1 ? one : many}`;
  const headline =
    dashboard.work && dashboard.offTrack !== null && dashboard.covers === "open" && open > 0
      ? `${n(dashboard.work.overdueTasks, "overdue task", "overdue tasks")} and ${n(dashboard.offTrack, "project", "projects")} off track, of ${count(open)} open.`
      : `${n(shown.length, "project", "projects")}${narrowed ? " with these filters" : ""}, ${count(open)} open.`;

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
            : headline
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
          <FilterBar
            label="Filter projects"
            filters={filters}
            clearHref={narrowed ? "/app/projects" : undefined}
          />
          <Suspense fallback={<ProjectsOverview {...overview} dashboard={dashboard} reading />}>
            <OverviewWithMoney {...overview} totals={totals} dashboardWith={dashboardWith} />
          </Suspense>
          <p className="m-0 text-sm">
            <Link href="/app/my-tasks" className="inline-flex min-h-11 items-center">
              My tasks
            </Link>
          </p>
          <ProjectList
            shown={shown}
            work={work}
            tools={tools}
            today={today}
            billing={billing}
            clientNames={clientNames}
            personName={personName}
            photos={photos}
          />
          <Suspense fallback={null}>
            <BreakdownWithMoney tools={tools} totals={totals} dashboardWith={dashboardWith} />
          </Suspense>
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
