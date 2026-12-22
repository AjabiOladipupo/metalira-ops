import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { EmptyState } from "@/components/empty-state";
import { KpiTile } from "@/components/kpi-tile";
import { AskLiraButton } from "@/components/lira/ask-lira-button";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { billingOff, hasAnyPack } from "@/lib/access";
import { STAGE_AMOUNT_KEPT } from "@/lib/modules";
import { workerAvatarUri } from "@/lib/avatar";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { formatDate, lagosToday } from "@/lib/dates";
import { STOCK_UNIT_LABELS, formatQuantity } from "@/lib/materials/stock";
import { formatNaira, koboToMajorString, sumKobo } from "@/lib/money";
import { defaultMilestoneServiceType, milestoneServiceTypesFor } from "@/lib/project-milestones";
import { SERVICE_TYPE_LABELS, formatPercentBps } from "@/lib/rate-cards";
import { canAccessHref } from "@/lib/nav";
import {
  MAX_PROJECT_MEMBERS,
  PROJECT_RUNNERS,
  PROJECT_STATUS_LABELS,
  PROJECT_STATUS_TONES,
  STAGE_MARKERS,
  STAGE_STATE_LABELS,
  costSoFar,
  formatMinutes,
  isProjectOverdue,
  stageStateOf,
  taskFilterOf,
} from "@/lib/projects";
import { cn } from "@/lib/utils";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { liraReadyForPage } from "../../_shell/lira-ready";
import { loadItems, loadStores } from "@/server/materials/stock";
import { loadPeoplePhotos } from "@/server/people/profile-photos";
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
import {
  MILESTONE_WHT_SETTERS,
  loadPhaseReviews,
  reviewAcceptUrl,
  type PhaseReviewOverview,
} from "@/server/projects/reviews";
import { loadProjectKpis, loadProjectRisks, loadRiskOwnerIds } from "@/server/projects/kpis";
import { loadProjectScope } from "@/server/projects/scope";
import {
  loadMyMembershipId,
  loadProjectTools,
  loadStageBilling,
  type StageBillingState,
} from "@/server/projects/simple";
import { loadProjectPlan, loadTaskWorkers } from "@/server/projects/tasks";
import { loadCostCategories } from "@/server/revenue/costs";

import { RouteGate } from "../../_shell/slots";
import { Section, plural } from "../../people/_components/display";
import { ProjectBudgetSection } from "../_components/budget-section";
import { EditSheet } from "../_components/edit-sheet";
import {
  StagesList,
  TimelineView,
  VIEW_LABELS,
  isPlanView,
  type PlanView,
} from "../_components/plan";
import { MilestoneForm } from "../_components/review-forms";
import { ProjectReviewSection } from "../_components/review-section";
import {
  AddMemberForm,
  ProjectForm,
  RemoveMemberButton,
  TagWorkForm,
} from "../_components/project-forms";
import { ProjectKpiSection, ProjectRiskSection } from "../_components/kpi-section";
import { ProjectScopeSection } from "../_components/scope-section";
import { AddStageForm, MarkStageDoneButton } from "../_components/stage-forms";
import { TaskWorkspace, type BoardPerson, type BoardTask } from "../_components/task-workspace";

export const metadata: Metadata = { title: "Project" };

/**
 * One project (slice 8.0; slice PJ.S, docs/PHASE_8.md "What PJ.S built"). Simple (the default):
 * a header with one Edit action, the tasks (a list grouped by status or a board, each task opening
 * in a side panel) and, for a client project, its stages and billing; the cost so far as one line
 * for roles that see it. Advanced adds the timeline, the stages list and templates, the stage
 * check (8.5), the work statement (8.2), targets and risks (8.3), the budget (8.4) and the shifts,
 * costs and materials counted on it. Runners edit; Finance reads.
 */
async function ProjectPage({
  params,
  searchParams,
}: {
  params: PageProps<"/app/projects/[id]">["params"];
  searchParams: PageProps<"/app/projects/[id]">["searchParams"];
}) {
  const say = await pageSay();
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const canRun = hasAnyPack(access, PROJECT_RUNNERS);
  // Slice 12.0: with Clients and billing off, no client, contract or stage amount is shown.
  const billing = !billingOff(access);
  const canReadCosts = canAccessHref(access, "/app/costs");
  const canReadStores = canAccessHref(access, "/app/stores");
  const { id } = await params;
  const query = await searchParams;
  const supabase = await createServerSupabase();
  const today = lagosToday();

  const project = await loadProject(supabase, organisationId, id);
  if (!project) notFound();

  const [
    tools,
    members,
    people,
    choices,
    plan,
    workers,
    loadedReviews,
    budget,
    myMembership,
    lira,
    stageBilling,
  ] = await Promise.all([
    loadProjectTools(supabase, organisationId),
    loadProjectMembers(supabase, organisationId, project.id),
    loadProjectPeople(supabase, organisationId),
    loadProjectChoices(supabase, organisationId),
    loadProjectPlan(supabase, organisationId, project.id),
    loadTaskWorkers(supabase, organisationId),
    loadPhaseReviews(supabase, organisationId, project.id),
    loadProjectBudget(supabase, organisationId, project.id),
    loadMyMembershipId(supabase, organisationId, session.user.id),
    canRun ? liraReadyForPage() : Promise.resolve(false),
    loadStageBilling(supabase, organisationId, id),
  ]);
  const advanced = tools === "advanced";
  const reviews = billing ? loadedReviews : withoutAmounts(loadedReviews);
  const rawView = Array.isArray(query.view) ? query.view[0] : query.view;
  const view: PlanView =
    isPlanView(rawView) && (advanced || rawView !== "timeline") ? rawView : "list";
  const filter = taskFilterOf(Array.isArray(query.tasks) ? query.tasks[0] : query.tasks);
  const closed = project.status === "cancelled";

  const personName = new Map(people.map((p) => [p.membershipId, p.name]));
  const nameOf = (membershipId: string | null) =>
    membershipId ? (personName.get(membershipId) ?? "A team member") : null;
  const clientName =
    project.projectType === "client" && billing
      ? (choices.names.get(project.clientId ?? "") ?? "Not found")
      : undefined;

  // Who a task can be for: a manager on the project (a member or its manager) or a working
  // worker. Workers' faces only for those already on a task (the list stays light).
  const onProject = new Set([
    ...members.map((m) => m.membershipId),
    ...(project.managerMembershipId ? [project.managerMembershipId] : []),
  ]);
  const assignedWorkers = new Set(
    plan.tasks.map((t) => t.assigneeWorkerId).filter((w): w is string => w !== null),
  );
  const photos = await loadPeoplePhotos(supabase, organisationId, {
    workerIds: [...assignedWorkers],
    membershipIds: [...onProject],
  });
  const boardPeople: BoardPerson[] = [
    ...people
      .filter((p) => onProject.has(p.membershipId))
      .map((p) => ({
        value: `m:${p.membershipId}`,
        label: p.name,
        avatar: null,
        photo: photos.members.get(p.membershipId),
      })),
    ...workers
      .filter((w) => w.working || assignedWorkers.has(w.workerId))
      .map((w) => ({
        value: `w:${w.workerId}`,
        label: w.name,
        avatar: assignedWorkers.has(w.workerId) ? workerAvatarUri(w.workerId) : null,
        photo: photos.workers.get(w.workerId),
      })),
  ];
  const boardTasks: BoardTask[] = plan.tasks.map((t) => ({
    id: t.id,
    title: t.title,
    notes: t.notes,
    phaseId: t.phaseId,
    status: t.status,
    dueDate: t.dueDate,
    startDate: t.startDate,
    priority: t.priority,
    assignee: t.assigneeMembershipId
      ? `m:${t.assigneeMembershipId}`
      : t.assigneeWorkerId
        ? `w:${t.assigneeWorkerId}`
        : null,
    updatedAt: t.updatedAt,
    createdAt: t.createdAt,
    checklist: t.checklist,
    waitsFor: t.waitsFor,
  }));

  const contractName =
    project.contractId && billing
      ? (choices.names.get(project.contractId) ?? "the project's contract")
      : null;
  const justAdded = (Array.isArray(query.new) ? query.new[0] : query.new) === "1";
  const cost = costSoFar(budget);
  const isManager = myMembership !== null && myMembership === project.managerMembershipId;
  const canMarkDone = canRun && !closed && (isManager || hasAnyPack(access, STAGE_MARKERS));
  const start = project.startDate ? formatDate(project.startDate) : null;
  const end = project.targetDate ? formatDate(project.targetDate) : null;

  const viewHref = (v: PlanView) => {
    const params = new URLSearchParams();
    if (v !== "list") params.set("view", v);
    if (filter !== "all") params.set("tasks", filter);
    const qs = params.toString();
    return `/app/projects/${project.id}${qs ? `?${qs}` : ""}`;
  };
  const views: PlanView[] = advanced ? ["list", "board", "timeline"] : ["list", "board"];

  const header = (
    <PageHeader
      back={{ href: "/app/projects", label: "Projects" }}
      eyebrow={
        !billing
          ? "Project"
          : project.projectType === "internal"
            ? "Internal project"
            : "Client project"
      }
      title={project.name}
      description={[
        clientName,
        start && end ? `${start} to ${end}` : start ? `from ${start}` : end ? `ends ${end}` : null,
        project.managerMembershipId ? `Manager: ${nameOf(project.managerMembershipId)}` : null,
        // Money review L4: the contract its stages bill under, also when it was picked for them.
        contractName ? `Billed under ${contractName}` : null,
      ]
        .filter(Boolean)
        .join(" · ")}
      actions={
        <>
          <Status tone={PROJECT_STATUS_TONES[project.status]}>
            {PROJECT_STATUS_LABELS[project.status]}
          </Status>
          {isProjectOverdue(project, today) ? <Status tone="action">Past end date</Status> : null}
          <nav
            aria-label="Task view"
            className="inline-flex rounded-xl border border-line p-0.5"
            data-testid="view-switcher"
          >
            {views.map((v) => (
              <Link
                key={v}
                href={viewHref(v)}
                scroll={false}
                aria-current={v === view ? "page" : undefined}
                className={cn(
                  "inline-flex min-h-10 items-center rounded-lg px-3 text-sm font-medium no-underline",
                  v === view
                    ? "bg-foreground text-background hover:text-background"
                    : "text-foreground hover:bg-surface hover:text-foreground",
                )}
              >
                {VIEW_LABELS[v]}
              </Link>
            ))}
          </nav>
          {canRun && lira && !closed ? (
            <AskLiraButton
              label="Ask Lira to set it up"
              question={`Set up the project ${project.name}${clientName ? ` for ${clientName}` : ""}: suggest its stages and tasks.`}
            />
          ) : null}
          {canRun ? (
            <EditSheet
              title="Edit the project"
              description="Its details, the people on it and the shifts it counts."
            >
              <section aria-labelledby="edit-details" className="flex flex-col gap-3">
                <h3 id="edit-details" className="m-0 type-h3">
                  Details
                </h3>
                <ProjectForm
                  project={project}
                  billing={billing}
                  clientName={clientName}
                  clients={choices.clients}
                  contracts={choices.contracts}
                  sites={choices.sites}
                  people={people
                    .filter((p) => p.runsProjects)
                    .map((p) => ({ value: p.membershipId, label: p.name }))}
                />
              </section>
              <MembersPanel
                projectId={project.id}
                members={members}
                nameOf={nameOf}
                addable={people
                  .filter((p) => !members.some((m) => m.membershipId === p.membershipId))
                  .map((p) => ({ value: p.membershipId, label: p.name }))}
                canAdd={!closed}
              />
              {closed ? null : (
                <section aria-labelledby="edit-work" className="flex flex-col gap-3">
                  <h3 id="edit-work" className="m-0 type-h3">
                    Shifts on this project
                  </h3>
                  {project.siteId || (project.contractId && billing) ? (
                    <TagWorkForm
                      projectId={project.id}
                      today={today}
                      where={
                        project.siteId
                          ? `at ${choices.names.get(project.siteId) ?? say("the project's {site}")}`
                          : `under ${choices.names.get(project.contractId ?? "") ?? "the project's contract"}`
                      }
                    />
                  ) : (
                    <p className="m-0 text-sm text-fg-muted">
                      {billing
                        ? say("Give the project {a site} or a contract to count its shifts.")
                        : say("Give the project {an office} to count its shifts.")}
                    </p>
                  )}
                </section>
              )}
            </EditSheet>
          ) : null}
        </>
      }
    />
  );

  const costLine = cost ? (
    <p className="m-0 text-sm" data-testid="project-cost-so-far">
      Cost so far: <span className="font-semibold tabular-nums">{formatNaira(cost.totalKobo)}</span>
      {cost.hidden.length > 0 ? (
        <span className="text-fg-muted"> ({cost.hidden.join(" and ")} not shown to your role)</span>
      ) : null}
    </p>
  ) : null;

  const tasksSection = (
    <Section
      id="tasks"
      title="Tasks"
      description={
        view === "timeline"
          ? "Stages and tasks by date."
          : "Click a task to open it. Change its status, who it's for and its date in place."
      }
    >
      {view === "timeline" ? (
        <TimelineView projectId={project.id} plan={plan} today={today} />
      ) : (
        <>
          {boardTasks.length === 0 && !(canRun && !closed) ? (
            <EmptyState
              message="No tasks yet."
              noAction="Shown only to roles that cannot add tasks."
            />
          ) : null}
          <TaskWorkspace
            projectId={project.id}
            tasks={boardTasks}
            people={boardPeople}
            phases={plan.phases.map((p) => ({ value: p.id, label: p.name }))}
            today={today}
            me={myMembership ? `m:${myMembership}` : null}
            canRun={canRun}
            closed={closed}
            advanced={advanced}
            view={view === "board" ? "board" : "list"}
            filter={filter}
          />
        </>
      )}
    </Section>
  );

  // Money review L4: the create confirmation names the contract chosen for the person.
  const added = justAdded ? (
    <p
      role="status"
      className="m-0 rounded-xl bg-surface px-4 py-3 text-sm"
      data-testid="project-added"
    >
      Project added.{" "}
      {project.projectType === "internal"
        ? "Add its tasks below."
        : contractName
          ? `Its stages bill under ${contractName}. Change it in Edit.`
          : "Choose the client's contract in Edit to bill its stages."}
    </p>
  ) : null;

  if (!advanced) {
    return (
      <>
        {header}
        {added}
        {costLine}
        {tasksSection}
        {project.projectType === "client" ? (
          <SimpleStages
            projectId={project.id}
            overview={reviews}
            billing={stageBilling}
            clientBilling={billing}
            canRun={canRun && !closed}
            canMarkDone={canMarkDone}
            canSetWht={hasAnyPack(access, MILESTONE_WHT_SETTERS)}
          />
        ) : null}
      </>
    );
  }

  return (
    <AdvancedPage
      header={
        <>
          {header}
          {added}
        </>
      }
      costLine={costLine}
      tasksSection={tasksSection}
      supabase={supabase}
      organisationId={organisationId}
      project={project}
      billing={billing}
      stageBilling={stageBilling}
      canRun={canRun}
      canSetWht={hasAnyPack(access, MILESTONE_WHT_SETTERS)}
      canReadCosts={canReadCosts}
      canReadStores={canReadStores}
      plan={plan}
      reviews={reviews}
      budget={budget}
      people={people}
    />
  );
}

/** The stage checks without what a client pays for them (slice 12.0: Clients and billing off). */
function withoutAmounts(overview: PhaseReviewOverview | null): PhaseReviewOverview | null {
  if (overview === null) return null;
  return {
    ...overview,
    bills: false,
    phases: overview.phases.map((p) => ({
      ...p,
      milestone: null,
      milestoneVersions: [],
      reviews: p.reviews.map((r) => ({
        ...r,
        milestoneId: null,
        amountKobo: null,
        invoice: null,
        link: null,
      })),
    })),
  };
}

const STAGE_BILLING_WORDS: Record<StageBillingState, string> = {
  unbilled: "In Ready to bill",
  drafted: "On a draft invoice",
  billed: "Invoiced",
  returned: "Credited, back in Ready to bill",
  stopped: "Credited, not billed again",
  kept: STAGE_AMOUNT_KEPT,
};

/**
 * Simple: each stage with its amount, done or not, and "Mark done and bill". A stage not done yet
 * takes or changes its amount (8.5's form, the service type's own WHT); a stage with no amount on
 * a project that bills is marked done only with a warning (money review M1). Where a done stage's
 * amount stands follows 8.7's returned and stopped states (money review L3).
 */
function SimpleStages({
  projectId,
  overview,
  billing,
  clientBilling,
  canRun,
  canMarkDone,
  canSetWht,
}: {
  projectId: string;
  overview: PhaseReviewOverview | null;
  billing: Map<string, StageBillingState>;
  /** Slice 12.0: false while the company has Clients and billing switched off. */
  clientBilling: boolean;
  canRun: boolean;
  canMarkDone: boolean;
  canSetWht: boolean;
}) {
  if (overview === null) return null;
  const bills = overview.bills;
  const serviceTypes = milestoneServiceTypesFor(overview.servicesCompany).map((t) => ({
    value: t,
    label: SERVICE_TYPE_LABELS[t],
  }));
  return (
    <Section
      id="stages"
      title={clientBilling ? "Stages and billing" : "Stages"}
      description={
        !clientBilling
          ? "The project's stages in order."
          : bills
            ? "A stage's amount goes to Ready to bill once it is marked done, then on the client's next invoice."
            : "Choose the client's contract in Edit to bill stages."
      }
    >
      {overview.phases.length === 0 ? (
        <EmptyState
          message={canRun ? "No stages yet. Add the first one below." : "No stages yet."}
          noAction="A section of a project page: its add form follows, or the sentence says who adds."
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="simple-stages">
          {overview.phases.map((phase) => {
            const state = stageStateOf(phase.reviews);
            const approved = phase.reviews.find((r) => r.decision === "approved") ?? null;
            const m = phase.milestone;
            const amount = m ? formatNaira(m.amountKobo) : null;
            const where = billing.get(phase.phaseId);
            return (
              <li
                key={phase.phaseId}
                className="flex flex-col gap-2 rounded-xl border border-line px-4 py-3 shadow-[var(--shadow-card)]"
                data-testid="stage-row"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="font-semibold break-words">{phase.name}</span>
                    <span className="text-sm text-fg-muted">
                      {amount ? (
                        <span className="tabular-nums">{amount} before VAT</span>
                      ) : bills ? (
                        "No amount"
                      ) : null}
                      {approved && m && where ? ` · ${STAGE_BILLING_WORDS[where]}` : null}
                      {approved?.invoice?.number && (where === "billed" || where === "drafted") ? (
                        <>
                          {" · "}
                          <Link href={`/app/invoices/${approved.invoice.id}`}>
                            Invoice {approved.invoice.number}
                          </Link>
                        </>
                      ) : null}
                      {approved && bills && !m ? " · Not billed" : null}
                      {where === "kept" ? STAGE_AMOUNT_KEPT : null}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <Status
                      tone={state === "done" ? "done" : state === "waiting" ? "action" : "pending"}
                    >
                      {STAGE_STATE_LABELS[state]}
                    </Status>
                    {state === "open" && canMarkDone ? (
                      <MarkStageDoneButton
                        projectId={projectId}
                        phaseId={phase.phaseId}
                        stage={phase.name}
                        amount={bills ? amount : null}
                        bills={bills}
                      />
                    ) : null}
                  </div>
                </div>
                {state === "open" && bills && canRun ? (
                  <details data-testid="stage-amount">
                    <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-semibold text-signal">
                      {m ? "Change amount" : "Set amount"}
                    </summary>
                    <div className="pt-2">
                      <MilestoneForm
                        projectId={projectId}
                        phaseId={phase.phaseId}
                        serviceTypes={serviceTypes}
                        defaultServiceType={defaultMilestoneServiceType(overview.servicesCompany)}
                        canSetWht={canSetWht}
                        current={
                          m
                            ? {
                                version: m.version,
                                amount: koboToMajorString(m.amountKobo),
                                serviceType: m.serviceType,
                                whtRate: formatPercentBps(m.whtRateBps).replace("%", ""),
                              }
                            : undefined
                        }
                      />
                    </div>
                  </details>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {canRun ? (
        <details open={overview.phases.length === 0}>
          <summary className="cursor-pointer text-sm font-semibold">Add a stage</summary>
          <div className="pt-3">
            <AddStageForm projectId={projectId} bills={bills} />
          </div>
        </details>
      ) : null}
    </Section>
  );
}

function MembersPanel({
  projectId,
  members,
  nameOf,
  addable,
  canAdd,
}: {
  projectId: string;
  members: Awaited<ReturnType<typeof loadProjectMembers>>;
  nameOf: (membershipId: string | null) => string | null;
  addable: { value: string; label: string }[];
  canAdd: boolean;
}) {
  return (
    <section aria-labelledby="edit-people" className="flex flex-col gap-3">
      <h3 id="edit-people" className="m-0 type-h3">
        People on it
      </h3>
      <p className="m-0 text-sm text-fg-muted">
        Managers on the project can be given its tasks. Up to {MAX_PROJECT_MEMBERS}.
      </p>
      {members.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">Nobody yet.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="project-members">
          {members.map((m) => {
            const name = nameOf(m.membershipId) ?? "A team member";
            return (
              <li
                key={m.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line px-4 py-2"
              >
                <span className="min-w-0 break-words">{name}</span>
                <RemoveMemberButton
                  projectId={projectId}
                  membershipId={m.membershipId}
                  name={name}
                />
              </li>
            );
          })}
        </ul>
      )}
      {canAdd && members.length < MAX_PROJECT_MEMBERS ? (
        <AddMemberForm projectId={projectId} people={addable} />
      ) : null}
    </section>
  );
}

/** Advanced: everything 8.0 to 8.8 built, below the same header and tasks. */
async function AdvancedPage({
  header,
  costLine,
  tasksSection,
  supabase,
  organisationId,
  project,
  billing,
  canRun,
  canSetWht,
  canReadCosts,
  canReadStores,
  plan,
  reviews,
  budget,
  people,
  stageBilling,
}: {
  header: React.ReactNode;
  costLine: React.ReactNode;
  tasksSection: React.ReactNode;
  supabase: Awaited<ReturnType<typeof createServerSupabase>>;
  organisationId: string;
  project: NonNullable<Awaited<ReturnType<typeof loadProject>>>;
  billing: boolean;
  canRun: boolean;
  canSetWht: boolean;
  canReadCosts: boolean;
  canReadStores: boolean;
  plan: Awaited<ReturnType<typeof loadProjectPlan>>;
  reviews: PhaseReviewOverview | null;
  budget: Awaited<ReturnType<typeof loadProjectBudget>>;
  people: Awaited<ReturnType<typeof loadProjectPeople>>;
  stageBilling: Map<string, StageBillingState>;
}) {
  const closed = project.status === "cancelled";
  const [
    scope,
    kpis,
    risks,
    ownerIds,
    companyToday,
    work,
    costs,
    movements,
    categories,
    items,
    stores,
  ] = await Promise.all([
    loadProjectScope(supabase, organisationId, project.id),
    loadProjectKpis(supabase, organisationId, project.id),
    loadProjectRisks(supabase, organisationId, project.id),
    loadRiskOwnerIds(supabase, organisationId, project.id),
    organisationToday(supabase, organisationId),
    loadProjectWorkSummary(supabase, organisationId, project.id),
    loadProjectCosts(supabase, organisationId, project.id, canReadCosts),
    loadProjectMovements(supabase, organisationId, project.id, canReadStores),
    canReadCosts ? loadCostCategories(supabase, organisationId) : Promise.resolve([]),
    canReadStores ? loadItems(supabase, organisationId) : Promise.resolve([]),
    canReadStores ? loadStores(supabase, organisationId) : Promise.resolve([]),
  ]);
  // The client accept link of each waiting check the reader decides (derived from its id on the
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
  const ownerOptions = people
    .filter((p) => ownerIds.has(p.membershipId))
    .map((p) => ({ value: p.membershipId, label: p.name }));
  const categoryName = new Map(categories.map((c) => [c.id, c.name]));
  const itemOf = new Map(items.map((i) => [i.id, i]));
  const storeName = new Map(stores.map((s) => [s.id, s.name]));
  const costTotal = costs ? sumKobo(costs.map((c) => c.amountKobo)) : 0n;
  // Stock out of a store is negative there; on the project, issues add and returns take away.
  const materialsTotal = movements ? -sumKobo(movements.map((m) => m.valueKobo)) : 0n;

  return (
    <>
      {header}
      {costLine}
      {tasksSection}

      <Section
        id="stages"
        title={billing ? "Stages and billing" : "Stages"}
        description={
          billing
            ? "The project's stages in order. A stage's amount is invoiced once a second person approves its stage check."
            : "The project's stages in order. A second person approves each stage check."
        }
      >
        <StagesList
          projectId={project.id}
          plan={plan}
          canRun={canRun}
          closed={closed}
          dated={project.startDate !== null}
        />
        <ProjectReviewSection
          projectId={project.id}
          overview={reviews}
          billing={billing}
          kept={new Set([...stageBilling].filter(([, s]) => s === "kept").map(([id]) => id))}
          canRun={canRun}
          canSetWht={canSetWht}
          closed={closed}
          linkUrls={reviewLinkUrls}
          nowMs={nowMs}
        />
      </Section>

      <ProjectScopeSection
        projectId={project.id}
        scope={scope}
        canRun={canRun}
        cancelled={closed}
      />

      <ProjectKpiSection
        projectId={project.id}
        kpis={kpis}
        canRun={canRun}
        cancelled={closed}
        today={companyToday}
      />

      <ProjectRiskSection
        projectId={project.id}
        risks={risks}
        canRun={canRun}
        cancelled={closed}
        owners={ownerOptions}
      />

      <ProjectBudgetSection
        projectId={project.id}
        budget={budget}
        canRun={canRun}
        cancelled={closed}
        phases={plan.phases.map((p) => ({ id: p.id, name: p.name }))}
      />

      <Section
        id="work"
        title="Shifts"
        description="Approved shifts and jobs counted on this project. Hours only; pay stays on Payroll. Count more in Edit."
      >
        {work === null ? (
          <p className="m-0 text-sm text-fg-muted">Shifts aren&apos;t shown to your role.</p>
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
      </Section>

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
          <EmptyState
            message="No costs on this project. Choose it when you log a cost."
            noAction="Costs are logged on the Costs page; the sentence says how."
          />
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
          <EmptyState
            message="No materials issued to this project. Choose it when you issue stock."
            noAction="Stock is issued on the Stores page; the sentence says how."
          />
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
