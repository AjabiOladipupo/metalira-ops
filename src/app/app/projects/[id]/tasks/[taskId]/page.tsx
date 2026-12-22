import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { formatDate, lagosToday } from "@/lib/dates";
import {
  MAX_CHECKLIST_ITEMS,
  TASK_PRIORITY_LABELS,
  TASK_STATUSES,
  TASK_STATUS_LABELS,
  TASK_STATUS_TONES,
  isTaskOverdue,
} from "@/lib/project-tasks";
import { PROJECT_RUNNERS } from "@/lib/projects";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadProject, loadProjectMembers, loadProjectPeople } from "@/server/projects/projects";
import { loadProjectPlan, loadTaskWorkers } from "@/server/projects/tasks";

import { RouteGate } from "../../../../_shell/slots";
import { DetailList, Section, plural } from "../../../../people/_components/display";
import {
  ChecklistAddForm,
  ChecklistRemoveButton,
  ChecklistTick,
  DependencyAddForm,
  DependencyRemoveButton,
  TaskForm,
  TaskStatusForm,
} from "../../../_components/plan-forms";

export const metadata: Metadata = { title: "Task" };

/**
 * One project task (slice 8.1; docs/PHASE_8.md "What 8.1 built"): its details, status,
 * checklist and the tasks it waits for (and that wait for it). Runners edit everything; Finance
 * reads. The person a task is for moves it from My tasks.
 */
async function TaskPage({
  params,
}: {
  params: PageProps<"/app/projects/[id]/tasks/[taskId]">["params"];
}) {
  const say = await pageSay();
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const canRun = hasAnyPack(access, PROJECT_RUNNERS);
  const { id, taskId } = await params;
  const supabase = await createServerSupabase();
  const today = lagosToday();

  const project = await loadProject(supabase, organisationId, id);
  if (!project) notFound();
  const [plan, people, members, workers] = await Promise.all([
    loadProjectPlan(supabase, organisationId, project.id),
    loadProjectPeople(supabase, organisationId),
    loadProjectMembers(supabase, organisationId, project.id),
    loadTaskWorkers(supabase, organisationId),
  ]);
  const task = plan.tasks.find((t) => t.id === taskId);
  if (!task) notFound();

  const editable = canRun && project.status !== "cancelled";
  const personName = new Map(people.map((p) => [p.membershipId, p.name]));
  const workerName = new Map(workers.map((w) => [w.workerId, w.name]));
  const who = task.assigneeWorkerId
    ? say`${workerName.get(task.assigneeWorkerId) ?? say("{A worker}")} ({worker})`
    : task.assigneeMembershipId
      ? (personName.get(task.assigneeMembershipId) ?? "A team member")
      : null;
  const titleOf = new Map(plan.tasks.map((t) => [t.id, t]));
  const phase = plan.phases.find((p) => p.id === task.phaseId);
  const waitsFor = task.waitsFor.map((tid) => titleOf.get(tid)).filter((t) => t !== undefined);
  const blocks = plan.tasks.filter((t) => t.waitsFor.includes(task.id));
  const onProject = new Set([
    ...members.map((m) => m.membershipId),
    ...(project.managerMembershipId ? [project.managerMembershipId] : []),
  ]);
  const managerOptions = people
    .filter((p) => onProject.has(p.membershipId) || p.membershipId === task.assigneeMembershipId)
    .map((p) => ({ value: `m:${p.membershipId}`, label: p.name }));
  const workerOptions = workers
    .filter((w) => w.working || w.workerId === task.assigneeWorkerId)
    .map((w) => ({ value: `w:${w.workerId}`, label: `${w.name} (${w.staffId})` }));
  const otherTasks = plan.tasks
    .filter((t) => t.id !== task.id && !task.waitsFor.includes(t.id) && t.status !== "cancelled")
    .map((t) => ({ value: t.id, label: t.title }));
  const checked = task.checklist.filter((i) => i.done).length;

  return (
    <>
      <PageHeader
        back={{ href: `/app/projects/${project.id}#plan`, label: project.name }}
        eyebrow={phase ? `Task · ${phase.name}` : "Task"}
        title={task.title}
        description={[who ?? "Nobody yet", task.dueDate ? `due ${formatDate(task.dueDate)}` : null]
          .filter(Boolean)
          .join(" · ")}
        actions={
          <div className="flex flex-wrap gap-2">
            <Status tone={TASK_STATUS_TONES[task.status]}>{TASK_STATUS_LABELS[task.status]}</Status>
            {isTaskOverdue(task, today) ? <Status tone="action">Overdue</Status> : null}
          </div>
        }
      />

      <Section id="details" title="Details">
        <DetailList
          items={[
            { label: "For", value: who },
            { label: "Phase", value: phase?.name },
            { label: "Priority", value: TASK_PRIORITY_LABELS[task.priority] },
            { label: "Starts", value: task.startDate ? formatDate(task.startDate) : null },
            { label: "Deadline", value: task.dueDate ? formatDate(task.dueDate) : null },
            {
              label: "Done on",
              value: task.doneAt ? formatDate(lagosToday(new Date(task.doneAt))) : null,
            },
            { label: "Notes", value: task.notes },
          ]}
        />
        {editable ? (
          <>
            <TaskStatusForm
              projectId={project.id}
              taskId={task.id}
              status={task.status}
              statuses={TASK_STATUSES}
              title={task.title}
            />
            <details className="pt-2">
              <summary className="cursor-pointer text-sm font-semibold">Edit task</summary>
              <div className="pt-3">
                <TaskForm
                  projectId={project.id}
                  task={{
                    id: task.id,
                    phaseId: task.phaseId,
                    title: task.title,
                    notes: task.notes,
                    assignee: task.assigneeWorkerId
                      ? `w:${task.assigneeWorkerId}`
                      : task.assigneeMembershipId
                        ? `m:${task.assigneeMembershipId}`
                        : "",
                    startDate: task.startDate,
                    dueDate: task.dueDate,
                    priority: task.priority,
                    status: task.status,
                    updatedAt: task.updatedAt,
                  }}
                  phases={plan.phases.map((p) => ({ value: p.id, label: p.name }))}
                  managers={managerOptions}
                  workers={workerOptions}
                />
              </div>
            </details>
          </>
        ) : null}
      </Section>

      <Section
        id="checklist"
        title="Checklist"
        description={
          task.checklist.length === 0
            ? undefined
            : `${checked} of ${plural(task.checklist.length, "item", "items")} checked`
        }
      >
        {task.checklist.length === 0 ? (
          <EmptyState
            message="No checklist for this task."
            noAction="A section of a project page: its add form follows, or the sentence says who adds."
          />
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1 p-0" data-testid="task-checklist">
            {task.checklist.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2">
                <ChecklistTick
                  projectId={project.id}
                  itemId={item.id}
                  label={item.label}
                  done={item.done}
                  disabled={!editable || task.status === "cancelled"}
                />
                {editable ? (
                  <ChecklistRemoveButton
                    projectId={project.id}
                    taskId={task.id}
                    itemId={item.id}
                    label={item.label}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {editable && task.checklist.length < MAX_CHECKLIST_ITEMS ? (
          <ChecklistAddForm projectId={project.id} taskId={task.id} />
        ) : null}
      </Section>

      <Section
        id="dependencies"
        title="Waits for"
        description="This task can't be marked done until these are done or cancelled."
      >
        {waitsFor.length === 0 ? (
          <p className="m-0 text-sm text-fg-muted">It waits for no other task.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="task-waits-for">
            {waitsFor.map((t) => (
              <li
                key={t.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line px-4 py-2"
              >
                <span className="min-w-0 break-words">
                  {t.title}
                  <span className="text-sm text-fg-muted"> · {TASK_STATUS_LABELS[t.status]}</span>
                </span>
                {editable ? (
                  <DependencyRemoveButton
                    projectId={project.id}
                    taskId={task.id}
                    dependsOnTaskId={t.id}
                    label={t.title}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {editable ? (
          <DependencyAddForm projectId={project.id} taskId={task.id} tasks={otherTasks} />
        ) : null}
        {blocks.length > 0 ? (
          <p className="m-0 text-sm text-fg-muted">
            Waiting for this task: {blocks.map((t) => t.title).join(", ")}.
          </p>
        ) : null}
      </Section>
    </>
  );
}

export default function Page({ params }: PageProps<"/app/projects/[id]/tasks/[taskId]">) {
  return (
    <RouteGate href="/app/projects/[id]/tasks/[taskId]">
      <TaskPage params={params} />
    </RouteGate>
  );
}
