"use client";

import { useSay } from "@/components/words";
import { Check, ChevronDown, ChevronUp, Square } from "lucide-react";
import { useActionState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  PHASE_STATUSES,
  PHASE_STATUS_LABELS,
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  TASK_STATUSES,
  TASK_STATUS_LABELS,
  type PhaseStatus,
  type TaskPriority,
  type TaskStatus,
} from "@/lib/project-tasks";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import {
  applyTemplateAction,
  movePhaseAction,
  removePhaseAction,
  saveChecklistItemAction,
  savePhaseAction,
  saveTaskAction,
  setDependencyAction,
  setTaskStatusAction,
  tickChecklistItemAction,
} from "@/server/projects/task-actions";
import { keepForm } from "@/lib/keep-form";

/**
 * A project's plan forms (slice 8.1, docs/PHASE_8.md "What 8.1 built"): phases, tasks, a task's
 * status, its "waits for" list and checklist, and sector templates. Each posts to a Server Action
 * that goes through `mutate()`; the database checks everything again (role, area, assignee,
 * loops, a cancelled project).
 */

const GRID = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] items-start gap-4";

export interface Option {
  value: string;
  label: string;
}

function Saved({ state, testId }: { state: CompanyFormState; testId?: string }) {
  if (!state?.ok) return null;
  return (
    <p role="status" className="m-0 text-sm font-medium" data-testid={testId}>
      {state.message}
    </p>
  );
}

function Refused({ state }: { state: CompanyFormState }) {
  return state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null;
}

export interface PhaseFormValues {
  id: string;
  name: string;
  startDate: string | null;
  endDate: string | null;
  status: PhaseStatus;
}

/** "Add a phase" (last in the order), or edit one. */
export function PhaseForm({ projectId, phase }: { projectId: string; phase?: PhaseFormValues }) {
  const say = useSay();
  const [state, formAction] = useActionState<CompanyFormState, FormData>(savePhaseAction, null);
  const values = state && !state.ok ? state.values : undefined;
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const pick = (name: "name" | "startDate" | "endDate", fallback = "") =>
    values?.[name] ?? phase?.[name] ?? fallback;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label={phase ? `Edit ${phase.name}` : "Add a stage"}
      data-testid={phase ? "phase-edit-form" : "phase-add-form"}
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="projectId" value={projectId} />
      {phase ? <input type="hidden" name="phaseId" value={phase.id} /> : null}
      <div className={GRID}>
        <Field
          label="Stage name"
          name="name"
          required
          maxLength={120}
          defaultValue={pick("name")}
          placeholder={say("{Site} survey")}
          error={errors?.name}
        />
        <Field
          label="Starts (optional)"
          name="startDate"
          type="date"
          defaultValue={pick("startDate")}
          error={errors?.startDate}
        />
        <Field
          label="Ends (optional)"
          name="endDate"
          type="date"
          defaultValue={pick("endDate")}
          error={errors?.endDate}
        />
        {phase ? (
          <SelectField
            label="Status"
            name="status"
            defaultValue={values?.status ?? phase.status}
            options={PHASE_STATUSES.map((s) => ({ value: s, label: PHASE_STATUS_LABELS[s] }))}
            error={errors?.status}
          />
        ) : null}
      </div>
      <Refused state={state} />
      <SubmitButton pendingLabel="Saving…" className="sm:w-auto sm:self-start sm:px-5">
        {phase ? "Save stage" : "Add stage"}
      </SubmitButton>
      <Saved state={state} testId={phase ? "phase-saved" : "phase-added"} />
    </form>
  );
}

/** "Move up", "Move down" and (for a phase with no task) "Remove" on a phase. */
export function PhaseControls({
  projectId,
  phaseId,
  name,
  first,
  last,
  empty,
}: {
  projectId: string;
  phaseId: string;
  name: string;
  first: boolean;
  last: boolean;
  empty: boolean;
}) {
  const [moveState, move, moving] = useActionState<CompanyFormState, FormData>(
    movePhaseAction,
    null,
  );
  const [removeState, remove, removing] = useActionState<CompanyFormState, FormData>(
    removePhaseAction,
    null,
  );
  const failed =
    (moveState && !moveState.ok && moveState.formError) ||
    (removeState && !removeState.ok && removeState.formError) ||
    null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {first ? null : (
        <form action={move} onReset={keepForm(moveState)}>
          <input type="hidden" name="projectId" value={projectId} />
          <input type="hidden" name="phaseId" value={phaseId} />
          <input type="hidden" name="direction" value="up" />
          <Button
            type="submit"
            variant="outline"
            size="sm"
            disabled={moving}
            aria-label={`Move ${name} up`}
          >
            <ChevronUp className="size-4" aria-hidden />
          </Button>
        </form>
      )}
      {last ? null : (
        <form action={move} onReset={keepForm(moveState)}>
          <input type="hidden" name="projectId" value={projectId} />
          <input type="hidden" name="phaseId" value={phaseId} />
          <input type="hidden" name="direction" value="down" />
          <Button
            type="submit"
            variant="outline"
            size="sm"
            disabled={moving}
            aria-label={`Move ${name} down`}
          >
            <ChevronDown className="size-4" aria-hidden />
          </Button>
        </form>
      )}
      {empty ? (
        <form action={remove} onReset={keepForm(removeState)}>
          <input type="hidden" name="projectId" value={projectId} />
          <input type="hidden" name="phaseId" value={phaseId} />
          <Button
            type="submit"
            variant="outline"
            size="sm"
            disabled={removing}
            aria-label={`Remove ${name}`}
          >
            {removing ? "Removing…" : "Remove"}
          </Button>
        </form>
      ) : null}
      {failed ? <span className="text-xs font-medium">{failed}</span> : null}
    </div>
  );
}

export interface TaskFormValues {
  id: string;
  phaseId: string | null;
  title: string;
  notes: string | null;
  /** "", "m:<membership id>" or "w:<worker id>". */
  assignee: string;
  startDate: string | null;
  dueDate: string | null;
  priority: TaskPriority;
  status: TaskStatus;
  /** The task's version as shown: saving an older page is refused (MLPTC). */
  updatedAt: string;
}

/**
 * "Add a task", or edit one. The assignee is a manager on the project or a worker of the company,
 * one at most; the database checks it again (MLPT3).
 */
export function TaskForm({
  projectId,
  task,
  phases,
  managers,
  workers,
  defaultPhaseId,
}: {
  projectId: string;
  task?: TaskFormValues;
  phases: readonly Option[];
  /** Managers on the project, values "m:<membership id>". */
  managers: readonly Option[];
  /** Workers still working, values "w:<worker id>". */
  workers: readonly Option[];
  defaultPhaseId?: string;
}) {
  const say = useSay();
  const [state, formAction] = useActionState<CompanyFormState, FormData>(saveTaskAction, null);
  const values = state && !state.ok ? state.values : undefined;
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const pick = (name: keyof TaskFormValues, fallback = "") =>
    values?.[name] ?? (task?.[name] as string | null | undefined) ?? fallback;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label={task ? "Task details" : "Add a task"}
      data-testid={task ? "task-edit-form" : "task-add-form"}
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="projectId" value={projectId} />
      {task ? <input type="hidden" name="taskId" value={task.id} /> : null}
      {task ? <input type="hidden" name="expectedUpdatedAt" value={task.updatedAt} /> : null}
      <div className={GRID}>
        <Field
          label="Task"
          name="title"
          required
          maxLength={160}
          defaultValue={pick("title")}
          placeholder={say("Walk the {site} with the client")}
          error={errors?.title}
        />
        <SelectField
          label="Stage"
          name="phaseId"
          defaultValue={pick("phaseId", defaultPhaseId ?? "")}
          placeholder="No stage"
          options={phases}
          error={errors?.phaseId}
        />
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`assignee-${task?.id ?? "new"}`} className="text-[13px] font-medium">
            For
          </label>
          <select
            id={`assignee-${task?.id ?? "new"}`}
            name="assignee"
            key={pick("assignee")}
            defaultValue={pick("assignee")}
            aria-invalid={errors?.assignee ? true : undefined}
            className="h-11 w-full min-w-0 rounded-lg border border-line bg-background px-3 text-[15px] text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal aria-invalid:border-foreground"
          >
            <option value="">Nobody yet</option>
            {managers.length > 0 ? (
              <optgroup label="Managers on the project">
                {managers.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {workers.length > 0 ? (
              <optgroup label={say("{Workers}")}>
                {workers.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </select>
          {errors?.assignee ? (
            <p className="m-0 text-xs font-medium text-foreground">{errors.assignee}</p>
          ) : null}
        </div>
        <SelectField
          label="Priority"
          name="priority"
          defaultValue={pick("priority", "normal")}
          options={TASK_PRIORITIES.map((p) => ({ value: p, label: TASK_PRIORITY_LABELS[p] }))}
          error={errors?.priority}
        />
        <Field
          label="Starts (optional)"
          name="startDate"
          type="date"
          defaultValue={pick("startDate")}
          error={errors?.startDate}
        />
        <Field
          label="Deadline (optional)"
          name="dueDate"
          type="date"
          defaultValue={pick("dueDate")}
          error={errors?.dueDate}
        />
        {task ? (
          <SelectField
            label="Status"
            name="status"
            defaultValue={pick("status", "todo")}
            options={TASK_STATUSES.map((s) => ({ value: s, label: TASK_STATUS_LABELS[s] }))}
            error={errors?.status}
          />
        ) : null}
      </div>
      <Field
        label="Notes (optional)"
        name="notes"
        maxLength={1000}
        defaultValue={pick("notes")}
        hint="Plain words, up to 1,000 characters. The person the task is for sees them."
        error={errors?.notes}
      />
      <Refused state={state} />
      <SubmitButton pendingLabel="Saving…" className="sm:w-auto sm:self-start sm:px-5">
        {task ? "Save task" : "Add task"}
      </SubmitButton>
      <Saved state={state} testId={task ? "task-saved" : "task-added"} />
    </form>
  );
}

/** The status picker on a task: every status for a runner, the assignee's own otherwise. */
export function TaskStatusForm({
  projectId,
  taskId,
  status,
  statuses,
  title,
}: {
  projectId?: string;
  taskId: string;
  status: TaskStatus;
  statuses: readonly TaskStatus[];
  title: string;
}) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(setTaskStatusAction, null);
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label={`Status of ${title}`}
      className="flex flex-wrap items-end gap-2"
      data-testid="task-status-form"
    >
      {projectId ? <input type="hidden" name="projectId" value={projectId} /> : null}
      <input type="hidden" name="taskId" value={taskId} />
      <SelectField
        label="Status"
        name="status"
        defaultValue={status}
        options={statuses.map((s) => ({ value: s, label: TASK_STATUS_LABELS[s] }))}
        className="min-w-40"
      />
      <SubmitButton pendingLabel="Saving…" className="w-auto px-5">
        Save status
      </SubmitButton>
      <Refused state={state} />
      <Saved state={state} testId="task-status-saved" />
    </form>
  );
}

/** A checklist item's tick box, for a runner or the task's assignee. */
export function ChecklistTick({
  projectId,
  itemId,
  label,
  done,
  disabled = false,
}: {
  projectId?: string;
  itemId: string;
  label: string;
  done: boolean;
  disabled?: boolean;
}) {
  const [state, formAction, pending] = useActionState<CompanyFormState, FormData>(
    tickChecklistItemAction,
    null,
  );
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      className="flex min-w-0 flex-1 flex-col gap-1"
    >
      {projectId ? <input type="hidden" name="projectId" value={projectId} /> : null}
      <input type="hidden" name="itemId" value={itemId} />
      <input type="hidden" name="done" value={done ? "no" : "yes"} />
      <button
        type="submit"
        disabled={disabled || pending}
        aria-pressed={done}
        aria-label={`${label}: ${done ? "done, untick" : "not done, tick"}`}
        className="flex min-h-11 w-full min-w-0 items-center gap-3 rounded-lg px-1 text-left text-[15px] hover:bg-surface disabled:cursor-not-allowed"
      >
        {done ? (
          <Check className="size-5 shrink-0" strokeWidth={2} aria-hidden />
        ) : (
          <Square className="size-5 shrink-0 text-fg-muted" strokeWidth={1.75} aria-hidden />
        )}
        <span className={done ? "min-w-0 break-words line-through" : "min-w-0 break-words"}>
          {label}
        </span>
      </button>
      {state && !state.ok && state.formError ? (
        <span className="text-xs font-medium">{state.formError}</span>
      ) : null}
    </form>
  );
}

/** "Add" an item to a task's checklist. */
export function ChecklistAddForm({ projectId, taskId }: { projectId: string; taskId: string }) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(
    saveChecklistItemAction,
    null,
  );
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Add to the checklist"
      className="flex flex-col gap-3"
      data-testid="checklist-add-form"
    >
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="taskId" value={taskId} />
      <div className={GRID}>
        <Field
          label="Checklist item"
          name="label"
          required
          maxLength={160}
          placeholder="Keys handed over"
          error={errors?.label}
        />
      </div>
      <Refused state={state} />
      <SubmitButton pendingLabel="Adding…" className="sm:w-auto sm:self-start sm:px-5">
        Add to checklist
      </SubmitButton>
      <Saved state={state} testId="checklist-saved" />
    </form>
  );
}

/** "Remove" on a checklist item. */
export function ChecklistRemoveButton({
  projectId,
  taskId,
  itemId,
  label,
}: {
  projectId: string;
  taskId: string;
  itemId: string;
  label: string;
}) {
  const [state, formAction, pending] = useActionState<CompanyFormState, FormData>(
    saveChecklistItemAction,
    null,
  );
  return (
    <form action={formAction} onReset={keepForm(state)} className="flex flex-col items-end gap-1">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="taskId" value={taskId} />
      <input type="hidden" name="itemId" value={itemId} />
      <input type="hidden" name="remove" value="yes" />
      <Button
        type="submit"
        variant="outline"
        size="sm"
        disabled={pending}
        aria-label={`Remove ${label} from the checklist`}
      >
        {pending ? "Removing…" : "Remove"}
      </Button>
      {state && !state.ok && state.formError ? (
        <span className="text-xs font-medium">{state.formError}</span>
      ) : null}
    </form>
  );
}

/** "This task waits for": add one of the project's other tasks (a loop is refused, MLPT4). */
export function DependencyAddForm({
  projectId,
  taskId,
  tasks,
}: {
  projectId: string;
  taskId: string;
  tasks: readonly Option[];
}) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(setDependencyAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Add a task it waits for"
      className="flex flex-col gap-3"
      data-testid="dependency-add-form"
    >
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="taskId" value={taskId} />
      <div className={GRID}>
        <SelectField
          label="Waits for"
          name="dependsOnTaskId"
          required
          placeholder={tasks.length === 0 ? "No other tasks" : "Choose a task"}
          options={tasks}
          error={errors?.dependsOnTaskId}
        />
      </div>
      <Refused state={state} />
      <SubmitButton pendingLabel="Adding…" className="sm:w-auto sm:self-start sm:px-5">
        Add
      </SubmitButton>
      <Saved state={state} testId="dependency-saved" />
    </form>
  );
}

/** "Remove" on one task this task waits for. */
export function DependencyRemoveButton({
  projectId,
  taskId,
  dependsOnTaskId,
  label,
}: {
  projectId: string;
  taskId: string;
  dependsOnTaskId: string;
  label: string;
}) {
  const [state, formAction, pending] = useActionState<CompanyFormState, FormData>(
    setDependencyAction,
    null,
  );
  return (
    <form action={formAction} onReset={keepForm(state)} className="flex flex-col items-end gap-1">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="taskId" value={taskId} />
      <input type="hidden" name="dependsOnTaskId" value={dependsOnTaskId} />
      <input type="hidden" name="remove" value="yes" />
      <Button
        type="submit"
        variant="outline"
        size="sm"
        disabled={pending}
        aria-label={`Stop waiting for ${label}`}
      >
        {pending ? "Removing…" : "Remove"}
      </Button>
      {state && !state.ok && state.formError ? (
        <span className="text-xs font-medium">{state.formError}</span>
      ) : null}
    </form>
  );
}

/** "Start from a template": adds a sector's starting phases and tasks, all editable. */
export function TemplateForm({
  projectId,
  templates,
  dated,
}: {
  projectId: string;
  templates: readonly (Option & { description: string })[];
  /** Whether the project has a start date, so the tasks get dates. */
  dated: boolean;
}) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(applyTemplateAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Start from a template"
      className="flex flex-col gap-3"
      data-testid="template-form"
    >
      <input type="hidden" name="projectId" value={projectId} />
      <div className={GRID}>
        <SelectField
          label="Template"
          name="template"
          required
          placeholder="Choose a template"
          options={templates}
          error={errors?.template}
        />
      </div>
      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm text-fg-muted">
        {templates.map((t) => (
          <li key={t.value}>
            <span className="font-medium text-foreground">{t.label}:</span> {t.description}
          </li>
        ))}
      </ul>
      <p className="m-0 text-sm text-fg-muted">
        {dated
          ? "Tasks are dated from the project's start date. Everything can be edited after."
          : "Give the project a start date first to date the tasks. Everything can be edited after."}
      </p>
      <Refused state={state} />
      <SubmitButton pendingLabel="Adding…" className="sm:w-auto sm:self-start sm:px-5">
        Add the template
      </SubmitButton>
      <Saved state={state} testId="template-added" />
    </form>
  );
}
