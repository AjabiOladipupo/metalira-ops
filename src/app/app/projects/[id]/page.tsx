import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { EmptyState } from "@/components/empty-state";
import { KpiTile } from "@/components/kpi-tile";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { formatDate, lagosToday } from "@/lib/dates";
import { STOCK_UNIT_LABELS, formatQuantity } from "@/lib/materials/stock";
import { formatNaira, sumKobo } from "@/lib/money";
import { canAccessHref } from "@/lib/nav";
import {
  MAX_PROJECT_MEMBERS,
  PROJECT_KIND_LABELS,
  PROJECT_RUNNERS,
  PROJECT_STATUS_LABELS,
  PROJECT_STATUS_TONES,
  formatMinutes,
  isProjectOverdue,
} from "@/lib/projects";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadItems, loadStores } from "@/server/materials/stock";
import {
  loadProject,
  loadProjectChoices,
  loadProjectCosts,
  loadProjectMembers,
  loadProjectMovements,
  loadProjectPeople,
  loadProjectWorkSummary,
} from "@/server/projects/projects";
import { organisationToday } from "@/server/business/contracts-data";
import { loadProjectBudget } from "@/server/projects/budget";
import { loadPhaseReviews, reviewAcceptUrl } from "@/server/projects/reviews";
import { loadProjectKpis, loadProjectRisks, loadRiskOwnerIds } from "@/server/projects/kpis";
import { loadProjectScope } from "@/server/projects/scope";
import { loadProjectPlan, loadTaskWorkers, type TaskView } from "@/server/projects/tasks";
import { loadCostCategories } from "@/server/revenue/costs";

import { RouteGate } from "../../_shell/slots";
import { DetailList, Section, plural } from "../../people/_components/display";
import { ProjectBudgetSection } from "../_components/budget-section";
import { ProjectPlanSection, isPlanView } from "../_components/plan";
import { ProjectReviewSection } from "../_components/review-section";
import { MILESTONE_WHT_SETTERS } from "@/server/projects/reviews";
import {
  AddMemberForm,
  ProjectForm,
  RemoveMemberButton,
  TagWorkForm,
} from "../_components/project-forms";
import { ProjectKpiSection, ProjectRiskSection } from "../_components/kpi-section";
import { ProjectScopeSection } from "../_components/scope-section";

export const metadata: Metadata = { title: "Project" };

/**
 * One project (slice 8.0; docs/PHASE_8.md "What 8.0 built"): its details, members, its plan
 * (slice 8.1: phases and tasks as a list, board or timeline), its scope (8.2), its KPIs and
 * risks and issues log (8.3), the work
 * tagged to it (days and hours, never pay) and the costs and materials logged against it on
 * Costs and Stores. Runners edit; Finance reads. Amounts here are only what Costs and Stores
 * already show their readers, plus the budget (slice 8.4: lines entered by a person, actuals
 * only for the roles that see them on screen).
 */
async function ProjectPage({
  params,
  searchParams,
}: {
  params: PageProps<"/app/projects/[id]">["params"];
  searchParams: PageProps<"/app/projects/[id]">["searchParams"];
}) {
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const canRun = hasAnyPack(access, PROJECT_RUNNERS);
  const canReadCosts = canAccessHref(access, "/app/costs");
  const canReadStores = canAccessHref(access, "/app/stores");
  const { id } = await params;
  const { view: rawView } = await searchParams;
  const view = isPlanView(rawView) ? rawView : "list";
  const supabase = await createServerSupabase();
  const today = lagosToday();

  const project = await loadProject(supabase, organisationId, id);
  if (!project) notFound();

  const [
    members,
    people,
    choices,
    work,
    costs,
    movements,
    categories,
    items,
    stores,
    plan,
    workers,
  ] = await Promise.all([
    loadProjectMembers(supabase, organisationId, project.id),
    loadProjectPeople(supabase, organisationId),
    loadProjectChoices(supabase, organisationId),
    loadProjectWorkSummary(supabase, organisationId, project.id),
    loadProjectCosts(supabase, organisationId, project.id, canReadCosts),
    loadProjectMovements(supabase, organisationId, project.id, canReadStores),
    canReadCosts ? loadCostCategories(supabase, organisationId) : Promise.resolve([]),
    canReadStores ? loadItems(supabase, organisationId) : Promise.resolve([]),
    canReadStores ? loadStores(supabase, organisationId) : Promise.resolve([]),
    loadProjectPlan(supabase, organisationId, project.id),
    loadTaskWorkers(supabase, organisationId),
  ]);
  // Slice 8.2: the scope statement and its change requests.
  // Slice 8.3: KPIs with their readings, and the risks and issues log.
  // Review L5: owners by the database's own rule, and readings dated by the company's own today
  // (as private.org_today), not Lagos's.
  // Slice 8.4: the budget, with the actuals the reader sees on screen.
  // Slice 8.5: each phase's sign-off and milestone.
  const [scope, kpis, risks, ownerIds, companyToday, budget, reviews] = await Promise.all([
    loadProjectScope(supabase, organisationId, project.id),
    loadProjectKpis(supabase, organisationId, project.id),
    loadProjectRisks(supabase, organisationId, project.id),
    loadRiskOwnerIds(supabase, organisationId, project.id),
    organisationToday(supabase, organisationId),
    loadProjectBudget(supabase, organisationId, project.id),
    loadPhaseReviews(supabase, organisationId, project.id),
  ]);
  // The client accept link of each waiting review the reader decides (derived from its id on the
  // server; never stored, never logged).
  const nowMs = new Date().getTime();
  const reviewLinkUrls: Record<string, string> = {};
  for (const phase of reviews?.phases ?? []) {
    for (const r of phase.reviews) {
      if (r.link && r.decision === null && r.youDecide && !r.requestedByYou) {
        reviewLinkUrls[r.link.id] = reviewAcceptUrl(r.link.id);
      }
    }
  }
  const personName = new Map(people.map((p) => [p.membershipId, p.name]));
  const nameOf = (membershipId: string | null) =>
    membershipId ? (personName.get(membershipId) ?? "A team member") : null;
  const workerName = new Map(workers.map((w) => [w.workerId, w.name]));
  const assigneeName = (task: TaskView) =>
    task.assigneeWorkerId
      ? (workerName.get(task.assigneeWorkerId) ?? "A worker")
      : nameOf(task.assigneeMembershipId);
  // A task is for a manager on the project (a member, or its project manager) or a worker.
  const onProject = new Set([
    ...members.map((m) => m.membershipId),
    ...(project.managerMembershipId ? [project.managerMembershipId] : []),
  ]);
  const managerOptions = people
    .filter((p) => onProject.has(p.membershipId))
    .map((p) => ({ value: `m:${p.membershipId}`, label: p.name }));
  // A risk's owner: a manager on the project or its manager, with Projects shown.
  const ownerOptions = people
    .filter((p) => ownerIds.has(p.membershipId))
    .map((p) => ({ value: p.membershipId, label: p.name }));
  const workerOptions = workers
    .filter((w) => w.working)
    .map((w) => ({ value: `w:${w.workerId}`, label: `${w.name} (${w.staffId})` }));
  const categoryName = new Map(categories.map((c) => [c.id, c.name]));
  const itemOf = new Map(items.map((i) => [i.id, i]));
  const storeName = new Map(stores.map((s) => [s.id, s.name]));
  const memberIds = new Set(members.map((m) => m.membershipId));
  const addable = people
    .filter((p) => !memberIds.has(p.membershipId))
    .map((p) => ({ value: p.membershipId, label: p.name }));
  const clientName =
    project.projectType === "client"
      ? (choices.names.get(project.clientId ?? "") ?? "Not found")
      : undefined;
  const where = project.siteId
    ? `at ${choices.names.get(project.siteId) ?? "the project's site"}`
    : project.contractId
      ? `under ${choices.names.get(project.contractId) ?? "the project's contract"}`
      : null;
  const costTotal = costs ? sumKobo(costs.map((c) => c.amountKobo)) : 0n;
  // Stock out of a store is negative there; on the project, issues add and returns take away.
  const materialsTotal = movements ? -sumKobo(movements.map((m) => m.valueKobo)) : 0n;

  return (
    <>
      <PageHeader
        back={{ href: "/app/projects", label: "Projects" }}
        eyebrow={project.projectType === "internal" ? "Internal project" : "Client project"}
        title={project.name}
        description={[
          clientName,
          PROJECT_KIND_LABELS[project.kind],
          project.targetDate ? `target ${formatDate(project.targetDate)}` : null,
        ]
          .filter(Boolean)
          .join(" · ")}
        actions={
          <div className="flex flex-wrap gap-2">
            <Status tone={PROJECT_STATUS_TONES[project.status]}>
              {PROJECT_STATUS_LABELS[project.status]}
            </Status>
            {isProjectOverdue(project, today) ? (
              <Status tone="action">Past target date</Status>
            ) : null}
          </div>
        }
      />

      <Section id="overview" title="Overview">
        <DetailList
          items={[
            {
              label: "For",
              value: project.projectType === "internal" ? "Internal" : clientName,
            },
            { label: "Kind", value: PROJECT_KIND_LABELS[project.kind] },
            {
              label: "Contract",
              value: project.contractId ? choices.names.get(project.contractId) : null,
            },
            {
              label: project.projectType === "internal" ? "Office" : "Site",
              value: project.siteId ? choices.names.get(project.siteId) : null,
            },
            { label: "Project manager", value: nameOf(project.managerMembershipId) },
            {
              label: "Start date",
              value: project.startDate ? formatDate(project.startDate) : null,
            },
            {
              label: "Target date",
              value: project.targetDate ? formatDate(project.targetDate) : null,
            },
            { label: "What it is", value: project.description },
          ]}
        />
        {canRun ? (
          <details className="pt-2">
            <summary className="cursor-pointer text-sm font-semibold">Edit details</summary>
            <div className="pt-3">
              <ProjectForm
                project={project}
                clientName={clientName}
                clients={choices.clients}
                contracts={choices.contracts}
                sites={choices.sites}
                people={people
                  .filter((p) => p.runsProjects)
                  .map((p) => ({ value: p.membershipId, label: p.name }))}
              />
            </div>
          </details>
        ) : null}
      </Section>

      <Section
        id="members"
        title="Members"
        description={`${plural(members.length, "member", "members")}. Up to ${MAX_PROJECT_MEMBERS} managers of the company.`}
      >
        {members.length === 0 ? (
          <EmptyState message="No members yet." />
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="project-members">
            {members.map((m) => {
              const name = nameOf(m.membershipId) ?? "A team member";
              return (
                <li
                  key={m.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line px-4 py-2"
                >
                  <span className="min-w-0 break-words">
                    {name}
                    <span className="text-sm text-fg-muted">
                      {" "}
                      · added {formatDate(m.addedAt.slice(0, 10))}
                    </span>
                  </span>
                  {canRun ? (
                    <RemoveMemberButton
                      projectId={project.id}
                      membershipId={m.membershipId}
                      name={name}
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        {canRun && project.status !== "cancelled" && members.length < MAX_PROJECT_MEMBERS ? (
          <AddMemberForm projectId={project.id} people={addable} />
        ) : null}
      </Section>

      <ProjectScopeSection
        projectId={project.id}
        scope={scope}
        canRun={canRun}
        cancelled={project.status === "cancelled"}
      />

      <ProjectKpiSection
        projectId={project.id}
        kpis={kpis}
        canRun={canRun}
        cancelled={project.status === "cancelled"}
        today={companyToday}
      />

      <ProjectRiskSection
        projectId={project.id}
        risks={risks}
        canRun={canRun}
        cancelled={project.status === "cancelled"}
        owners={ownerOptions}
      />

      <Section
        id="plan"
        title="Plan"
        description="Phases and tasks: who does what, and by when. Each phase's sign-off and milestone below."
      >
        <ProjectPlanSection
          projectId={project.id}
          plan={plan}
          today={today}
          view={view}
          canRun={canRun}
          closed={project.status === "cancelled"}
          dated={project.startDate !== null}
          assigneeName={assigneeName}
          managers={managerOptions}
          workers={workerOptions}
        />
        <ProjectReviewSection
          projectId={project.id}
          overview={reviews}
          canRun={canRun}
          canSetWht={hasAnyPack(access, MILESTONE_WHT_SETTERS)}
          closed={project.status === "cancelled"}
          linkUrls={reviewLinkUrls}
          nowMs={nowMs}
        />
      </Section>

      <Section
        id="work"
        title="Work"
        description="Approved shifts and jobs tagged to this project. Hours only; pay stays on Payroll."
      >
        {work === null ? (
          <p className="m-0 text-sm text-fg-muted">Work isn&apos;t shown to your role.</p>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-3">
            <KpiTile label="Days" value={work.days.toLocaleString("en-NG")} variant="filled" />
            <KpiTile label="People" value={work.workers.toLocaleString("en-NG")} variant="filled" />
            <KpiTile label="Hours" value={formatMinutes(work.minutes)} variant="filled" />
            <KpiTile
              label="Overtime"
              value={formatMinutes(work.otMinutes)}
              note={work.jobs > 0 ? plural(work.jobs, "job", "jobs") : undefined}
              variant="filled"
            />
          </div>
        )}
        {work && work.first && work.last ? (
          <p className="m-0 text-sm text-fg-muted">
            From {formatDate(work.first)} to {formatDate(work.last)}.
          </p>
        ) : null}
        {canRun && project.status !== "cancelled" ? (
          where ? (
            <TagWorkForm projectId={project.id} today={today} where={where} />
          ) : (
            <p className="m-0 text-sm text-fg-muted">
              Give the project a site or a contract to tag its work.
            </p>
          )
        ) : null}
      </Section>

      <ProjectBudgetSection
        projectId={project.id}
        budget={budget}
        canRun={canRun}
        cancelled={project.status === "cancelled"}
        phases={plan.phases.map((p) => ({ id: p.id, name: p.name }))}
      />

      <Section
        id="costs"
        title="Costs"
        description={
          costs === null
            ? undefined
            : `${plural(costs.length, "entry", "entries")} · ${formatNaira(costTotal)} as logged`
        }
      >
        {costs === null ? (
          <p className="m-0 text-sm text-fg-muted">Costs aren&apos;t shown to your role.</p>
        ) : costs.length === 0 ? (
          <EmptyState message="No costs tagged to this project. Choose it when you log a cost." />
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="project-costs">
            {costs.map((c) => (
              <li
                key={c.id}
                className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1 rounded-lg border border-line px-4 py-2"
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="break-words">{c.description}</span>
                  <span className="text-sm text-fg-muted">
                    {categoryName.get(c.categoryId) ?? "Category"} · {formatDate(c.entryDate)}
                    {c.reversesId ? " · Reversal" : ""}
                  </span>
                </span>
                <span className="font-semibold tabular-nums">{formatNaira(c.amountKobo)}</span>
              </li>
            ))}
          </ul>
        )}
        {costs !== null && canReadCosts ? (
          <p className="m-0 text-sm">
            <Link href="/app/costs">Log a cost on Costs</Link>
          </p>
        ) : null}
      </Section>

      <Section
        id="materials"
        title="Materials"
        description={
          movements === null
            ? undefined
            : `${plural(movements.length, "movement", "movements")} · ${formatNaira(materialsTotal)} issued less returned, at average cost`
        }
      >
        {movements === null ? (
          <p className="m-0 text-sm text-fg-muted">Stores aren&apos;t shown to your role.</p>
        ) : movements.length === 0 ? (
          <EmptyState message="No materials issued to this project. Choose it when you issue stock." />
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="project-materials">
            {movements.map((m) => {
              const item = itemOf.get(m.itemId);
              const qty = m.qtyMilli < 0n ? -m.qtyMilli : m.qtyMilli;
              return (
                <li
                  key={m.id}
                  className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1 rounded-lg border border-line px-4 py-2"
                >
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="break-words">
                      {m.kind === "issue" ? "Issued" : "Returned"}: {item?.name ?? "Item"},{" "}
                      {formatQuantity(qty)} {item ? STOCK_UNIT_LABELS[item.unit] : ""}
                    </span>
                    <span className="text-sm text-fg-muted">
                      {storeName.get(m.storeId) ?? "Store"} · {formatDate(m.movementDate)}
                    </span>
                  </span>
                  <span className="font-semibold tabular-nums">
                    {formatNaira(m.valueKobo < 0n ? -m.valueKobo : m.valueKobo)}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </>
  );
}

export default function Page({ params, searchParams }: PageProps<"/app/projects/[id]">) {
  return (
    <RouteGate href="/app/projects/[id]">
      <ProjectPage params={params} searchParams={searchParams} />
    </RouteGate>
  );
}
