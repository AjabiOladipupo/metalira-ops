import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { PERSONAL_NUMBER_MESSAGE, hasPersonalNumber } from "@/lib/personal-number";
import { PROJECT_RUNNERS } from "@/lib/projects";
import {
  PHASE_STATUSES,
  TASK_PRIORITIES,
  TASK_STATUSES,
  isPhaseStatus,
  isTaskPriority,
  isTaskStatus,
  type PhaseStatus,
  type TaskPriority,
  type TaskStatus,
} from "@/lib/project-tasks";
import { PROJECT_TEMPLATES, findTemplate, planFromTemplate } from "@/lib/project-templates";
import { MANAGER_ROLES } from "@/lib/roles";
import { refusalText } from "@/lib/refusals";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { simpleRefusal } from "@/server/projects/simple-refusal";
import type { Database, Json } from "@/types/db";

/**
 * Slice 8.1: phases and tasks (docs/PHASE_8.md "What 8.1 built"; migration
 * 20261211110000_project_tasks.sql).
 *
 * - Project runners (PROJECT_RUNNERS, the Projects area) write phases, tasks, dependencies,
 *   checklists and templates through one definer each; the database checks the role, the area,
 *   the project (never a cancelled one), the assignee and loops again. Every row is audited by
 *   the row triggers.
 * - A task's assignee moves their own task's status and ticks its checklist: managers here
 *   (`setTaskStatusSpec`, `tickChecklistItemSpec`, any manager role; the database decides whether
 *   they are the assignee), workers from the worker app (src/server/projects/my-task-actions.ts).
 * - Registered with `agent: false`: Lira's project assistant is 8.6. No amounts anywhere.
 */

type Client = SupabaseClient<Database>;

const NO_CONTROL = /^[^\p{Cc}<>]*$/u;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const yes = (v: unknown) => v === true || v === "yes" || v === "true" || v === "on";

const plainText = (min: number, max: number, what: string) =>
  z
    .string()
    .trim()
    .min(min, `Say ${what}`)
    .max(max, `Keep it to ${max.toLocaleString("en-NG")} characters`)
    .regex(NO_CONTROL, "Remove the special characters")
    .refine((v) => !/(:\/\/|www\.)/i.test(v), "Leave out web addresses")
    .refine((v) => !hasPersonalNumber(v), PERSONAL_NUMBER_MESSAGE);

const realDate = z
  .string()
  .trim()
  .regex(DATE, "Use a date like 2026-12-01.")
  .refine((v) => {
    const t = Date.parse(`${v}T00:00:00Z`);
    return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
  }, "Use a real date.")
  .refine((v) => v >= "2000-01-01" && v <= "2100-12-31", "Use a date from 2000 to 2100.");

const optionalDate = z.preprocess(blankToNull, realDate.nullable().default(null));
const optionalId = (message: string) =>
  z.preprocess(blankToNull, z.uuid(message).nullable().default(null));
const flag = z.preprocess(yes, z.boolean()).default(false);

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

const FIELD_OF: Readonly<Record<string, string>> = {
  MLPT1: "phaseId",
  MLPT3: "assignee",
  MLPT4: "dependsOnTaskId",
  MLPT8: "label",
  MLPTB: "dependsOnTaskId",
};

/** Database refusals in plain English. */
export function fromTaskDbError(error: { code: string; message: string }): never {
  // Slice PJ.S: an Advanced project tool while the company uses Simple (MLJS1).
  simpleRefusal(error);
  // Slice PJ.S (security review L2): say what to do when a task waits for an open one.
  if (error.code === "MLPT5") {
    throw new MutationError(
      "invalid",
      "This task waits for another task that isn't done. Finish that one first, or open the task and remove it under Waits for.",
    );
  }
  if (
    /^MLPT[1-9A-C]$/.test(error.code) ||
    error.code === "22023" ||
    error.code === "P0002" ||
    error.code === "MLPJ8"
  ) {
    const field = FIELD_OF[error.code];
    throw new MutationError("invalid", error.message, field ? { [field]: error.message } : {});
  }
  if (error.code === "MLAR1") throw new MutationError("forbidden", error.message);
  if (error.code === "42501") {
    throw new MutationError(
      "forbidden",
      "Only an owner, a super admin, an admin, an operations manager or someone with Projects changes a project's plan.",
    );
  }
  if (error.code === "23505") {
    throw new MutationError("invalid", "That was already saved. Refresh the page.");
  }
  // Slice 11.0: any other refusal of ours says why in the central map (src/lib/refusals.ts).
  const plain = refusalText(error.code);
  if (plain) throw new MutationError("invalid", plain);
  throw new Error(`Project task write failed (${error.code})`);
}

// ---------------------------------------------------------------------------
// Phases
// ---------------------------------------------------------------------------

export const savePhaseSchema = z
  .object({
    projectId: z.uuid("Choose the project."),
    phaseId: optionalId("Choose the phase."),
    name: plainText(2, 120, "the phase's name"),
    startDate: optionalDate,
    endDate: optionalDate,
    status: z.preprocess(
      blankToNull,
      z.enum(PHASE_STATUSES, "Choose the phase's status.").nullable().default(null),
    ),
  })
  .superRefine((v, ctx) => {
    if (v.startDate !== null && v.endDate !== null && v.endDate < v.startDate) {
      ctx.addIssue({
        code: "custom",
        path: ["endDate"],
        message: "The phase ends on or after it starts.",
      });
    }
  });

export const savePhaseSpec: MutationSpec<typeof savePhaseSchema, { id: string }> = {
  area: "projects",
  schema: savePhaseSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("save_project_phase", {
      p_organisation_id: organisationId,
      p_project_id: data.projectId,
      p_phase_id: data.phaseId ?? undefined,
      p_name: data.name,
      p_start_date: data.startDate ?? undefined,
      p_end_date: data.endDate ?? undefined,
      p_status: data.status ?? undefined,
    });
    if (error) fromTaskDbError(error);
    return { id: String((saved as { id?: string } | null)?.id ?? "") };
  },
};

export const movePhaseSchema = z.object({
  phaseId: z.uuid("Choose the phase."),
  direction: z.enum(["up", "down"], "Choose up or down."),
});

export const movePhaseSpec: MutationSpec<typeof movePhaseSchema, { moved: boolean }> = {
  area: "projects",
  schema: movePhaseSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("move_project_phase", {
      p_organisation_id: organisationId,
      p_phase_id: data.phaseId,
      p_up: data.direction === "up",
    });
    if (error) fromTaskDbError(error);
    return { moved: (saved as { moved?: boolean } | null)?.moved === true };
  },
};

export const removePhaseSchema = z.object({ phaseId: z.uuid("Choose the phase.") });

export const removePhaseSpec: MutationSpec<typeof removePhaseSchema, { removed: boolean }> = {
  area: "projects",
  schema: removePhaseSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("remove_project_phase", {
      p_organisation_id: organisationId,
      p_phase_id: data.phaseId,
    });
    if (error) fromTaskDbError(error);
    return { removed: true };
  },
};

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

/** The assignee picker's value: "" (nobody), "m:<membership id>" or "w:<worker id>". */
export function parseAssignee(value: string | null): {
  membershipId: string | null;
  workerId: string | null;
} {
  if (!value) return { membershipId: null, workerId: null };
  const [kind, id] = [value.slice(0, 2), value.slice(2)];
  return kind === "m:"
    ? { membershipId: id, workerId: null }
    : { membershipId: null, workerId: kind === "w:" ? id : null };
}

const assigneeValue = z.preprocess(
  blankToNull,
  z
    .string()
    .regex(
      /^[mw]:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      "Choose who the task is for.",
    )
    .nullable()
    .default(null),
);

export const saveTaskSchema = z
  .object({
    projectId: z.uuid("Choose the project."),
    taskId: optionalId("Choose the task."),
    phaseId: optionalId("Choose the phase."),
    title: plainText(2, 160, "what the task is"),
    notes: z.preprocess(blankToNull, plainText(1, 1000, "the notes").nullable().default(null)),
    assignee: assigneeValue,
    startDate: optionalDate,
    dueDate: optionalDate,
    priority: z.enum(TASK_PRIORITIES, "Choose the priority.").default("normal"),
    status: z.enum(TASK_STATUSES, "Choose the status.").default("todo"),
    /** The task's updated_at as the edit form showed it (review L6b, MLPTC). */
    expectedUpdatedAt: z.preprocess(
      blankToNull,
      z.string().trim().max(64).nullable().default(null),
    ),
  })
  .superRefine((v, ctx) => {
    if (v.taskId !== null && v.expectedUpdatedAt === null) {
      ctx.addIssue({
        code: "custom",
        path: ["expectedUpdatedAt"],
        message: "Refresh the page and try again.",
      });
    }
    if (v.startDate !== null && v.dueDate !== null && v.dueDate < v.startDate) {
      ctx.addIssue({
        code: "custom",
        path: ["dueDate"],
        message: "The deadline is on or after the start date.",
      });
    }
  });

export const saveTaskSpec: MutationSpec<typeof saveTaskSchema, { id: string }> = {
  area: "projects",
  schema: saveTaskSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const who = parseAssignee(data.assignee);
    const { data: saved, error } = await supabase.rpc("save_project_task", {
      p_organisation_id: organisationId,
      p_project_id: data.projectId,
      p_task_id: data.taskId ?? undefined,
      p_phase_id: data.phaseId ?? undefined,
      p_title: data.title,
      p_notes: data.notes ?? undefined,
      p_assignee_membership_id: who.membershipId ?? undefined,
      p_assignee_worker_id: who.workerId ?? undefined,
      p_start_date: data.startDate ?? undefined,
      p_due_date: data.dueDate ?? undefined,
      p_priority: data.priority,
      p_status: data.status,
      p_expected_updated_at: data.expectedUpdatedAt ?? undefined,
    });
    if (error) fromTaskDbError(error);
    return { id: String((saved as { id?: string } | null)?.id ?? "") };
  },
};

export const setTaskStatusSchema = z.object({
  taskId: z.uuid("Choose the task."),
  status: z.enum(TASK_STATUSES, "Choose the status."),
});

/**
 * A task's status: a project runner sets any; the manager the task is for sets to do, in
 * progress, blocked or done (the database decides who they are, MLPT6). Any manager role may
 * call it, so a line manager on a project can move their own task.
 */
export const setTaskStatusSpec: MutationSpec<typeof setTaskStatusSchema, { status: TaskStatus }> = {
  area: "projects",
  schema: setTaskStatusSchema,
  roles: [...MANAGER_ROLES, "projects"],
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_project_task_status", {
      p_organisation_id: organisationId,
      p_task_id: data.taskId,
      p_status: data.status,
    });
    if (error) fromTaskDbError(error);
    return { status: data.status };
  },
};

export const setDependencySchema = z.object({
  taskId: z.uuid("Choose the task."),
  dependsOnTaskId: z.uuid("Choose the task it waits for."),
  remove: flag,
});

export const setDependencySpec: MutationSpec<typeof setDependencySchema, { removed: boolean }> = {
  area: "projects",
  schema: setDependencySchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("set_project_task_dependency", {
      p_organisation_id: organisationId,
      p_task_id: data.taskId,
      p_depends_on_task_id: data.dependsOnTaskId,
      p_remove: data.remove,
    });
    if (error) fromTaskDbError(error);
    return { removed: (saved as { removed?: boolean } | null)?.removed === true };
  },
};

/** The worker app's "Mark done" and "Not done yet" (src/server/projects/my-task-actions.ts). */
export const myTaskDoneSchema = z.object({
  taskId: z.uuid("Choose the task."),
  done: z.boolean(),
});

/** The worker app's checklist tick box. */
export const myChecklistTickSchema = z.object({
  itemId: z.uuid("Choose the item."),
  done: z.boolean(),
});

// ---------------------------------------------------------------------------
// Checklists
// ---------------------------------------------------------------------------

export const saveChecklistItemSchema = z
  .object({
    taskId: z.uuid("Choose the task."),
    itemId: optionalId("Choose the item."),
    label: z.preprocess(blankToNull, plainText(1, 160, "what to check").nullable().default(null)),
    remove: flag,
  })
  .superRefine((v, ctx) => {
    if (v.remove && v.itemId === null) {
      ctx.addIssue({ code: "custom", path: ["itemId"], message: "Choose the item to remove." });
    }
    if (!v.remove && v.label === null) {
      ctx.addIssue({ code: "custom", path: ["label"], message: "Say what to check." });
    }
  });

export const saveChecklistItemSpec: MutationSpec<
  typeof saveChecklistItemSchema,
  { removed: boolean }
> = {
  area: "projects",
  schema: saveChecklistItemSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("save_project_checklist_item", {
      p_organisation_id: organisationId,
      p_task_id: data.taskId,
      p_item_id: data.itemId ?? undefined,
      p_label: data.label ?? undefined,
      p_remove: data.remove,
    });
    if (error) fromTaskDbError(error);
    return { removed: data.remove };
  },
};

export const tickChecklistItemSchema = z.object({
  itemId: z.uuid("Choose the item."),
  done: flag,
});

/** Ticks a checklist item: a project runner, or the manager the task is for (MLPT6). */
export const tickChecklistItemSpec: MutationSpec<
  typeof tickChecklistItemSchema,
  { done: boolean }
> = {
  area: "projects",
  schema: tickChecklistItemSchema,
  roles: [...MANAGER_ROLES, "projects"],
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("tick_project_checklist_item", {
      p_organisation_id: organisationId,
      p_item_id: data.itemId,
      p_done: data.done,
    });
    if (error) fromTaskDbError(error);
    return { done: data.done };
  },
};

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

const TEMPLATE_KEYS = PROJECT_TEMPLATES.map((t) => t.key) as [string, ...string[]];

export const applyTemplateSchema = z.object({
  projectId: z.uuid("Choose the project."),
  template: z.enum(TEMPLATE_KEYS, "Choose a template."),
});

/**
 * Adds a sector template's phases, tasks and checklists to a project, dated from the project's
 * start date when it has one, all or nothing (apply_project_template).
 */
export const applyTemplateSpec: MutationSpec<
  typeof applyTemplateSchema,
  { phases: number; tasks: number }
> = {
  area: "projects",
  schema: applyTemplateSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const template = findTemplate(data.template);
    if (!template) throw new MutationError("invalid", "Choose a template.");
    const { data: project, error: readError } = await supabase
      .from("projects")
      .select("start_date")
      .eq("organisation_id", organisationId)
      .eq("id", data.projectId)
      .maybeSingle();
    if (readError) throw new Error(`Could not read the project (${readError.code})`);
    if (!project) throw new MutationError("invalid", "That project wasn't found.");
    const plan = planFromTemplate(template, project.start_date);
    const { data: saved, error } = await supabase.rpc("apply_project_template", {
      p_organisation_id: organisationId,
      p_project_id: data.projectId,
      p_plan: plan as unknown as Json,
    });
    if (error) fromTaskDbError(error);
    const row = (saved ?? {}) as { phases?: number; tasks?: number };
    return { phases: Number(row.phases ?? 0), tasks: Number(row.tasks ?? 0) };
  },
};

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface PhaseView {
  id: string;
  name: string;
  position: number;
  startDate: string | null;
  endDate: string | null;
  status: PhaseStatus;
}

export interface ChecklistItemView {
  id: string;
  label: string;
  done: boolean;
}

export interface TaskView {
  id: string;
  phaseId: string | null;
  title: string;
  notes: string | null;
  assigneeMembershipId: string | null;
  assigneeWorkerId: string | null;
  startDate: string | null;
  dueDate: string | null;
  priority: TaskPriority;
  status: TaskStatus;
  doneAt: string | null;
  createdAt: string;
  /** The row's version: an edit saves only while it is unchanged (MLPTC). */
  updatedAt: string;
  checklist: ChecklistItemView[];
  /** Ids of the tasks this one waits for. */
  waitsFor: string[];
}

export interface ProjectPlan {
  phases: PhaseView[];
  tasks: TaskView[];
}

/** A project's phases and tasks with their checklists and dependencies, under the person's RLS. */
export async function loadProjectPlan(
  supabase: Client,
  organisationId: string,
  projectId: string,
): Promise<ProjectPlan> {
  const [phases, tasks, deps, items] = await Promise.all([
    supabase
      .from("project_phases")
      .select("id, name, position, start_date, end_date, status")
      .eq("organisation_id", organisationId)
      .eq("project_id", projectId)
      .order("position"),
    supabase
      .from("project_tasks")
      .select(
        "id, phase_id, title, notes, assignee_membership_id, assignee_worker_id, start_date, due_date, priority, status, done_at, created_at, updated_at",
      )
      .eq("organisation_id", organisationId)
      .eq("project_id", projectId)
      .order("due_date", { ascending: true, nullsFirst: false })
      .order("created_at")
      .order("id")
      .limit(1000),
    supabase
      .from("project_task_dependencies")
      .select("task_id, depends_on_task_id")
      .eq("organisation_id", organisationId)
      .eq("project_id", projectId)
      .limit(5000),
    supabase
      .from("project_task_checklist_items")
      .select("id, task_id, label, position, done_at")
      .eq("organisation_id", organisationId)
      .eq("project_id", projectId)
      .order("position")
      .limit(10000),
  ]);
  for (const r of [phases, tasks, deps, items]) {
    if (r.error) throw new Error(`Could not read the project's plan (${r.error.code})`);
  }
  const checklistOf = new Map<string, ChecklistItemView[]>();
  for (const i of items.data ?? []) {
    const list = checklistOf.get(i.task_id) ?? [];
    list.push({ id: i.id, label: i.label, done: i.done_at !== null });
    checklistOf.set(i.task_id, list);
  }
  const waitsOf = new Map<string, string[]>();
  for (const d of deps.data ?? []) {
    const list = waitsOf.get(d.task_id) ?? [];
    list.push(d.depends_on_task_id);
    waitsOf.set(d.task_id, list);
  }
  return {
    phases: (phases.data ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      position: p.position,
      startDate: p.start_date,
      endDate: p.end_date,
      status: isPhaseStatus(p.status) ? p.status : "not_started",
    })),
    tasks: (tasks.data ?? []).map((t) => ({
      id: t.id,
      phaseId: t.phase_id,
      title: t.title,
      notes: t.notes,
      assigneeMembershipId: t.assignee_membership_id,
      assigneeWorkerId: t.assignee_worker_id,
      startDate: t.start_date,
      dueDate: t.due_date,
      priority: isTaskPriority(t.priority) ? t.priority : "normal",
      status: isTaskStatus(t.status) ? t.status : "todo",
      doneAt: t.done_at,
      createdAt: t.created_at,
      updatedAt: t.updated_at,
      checklist: checklistOf.get(t.id) ?? [],
      waitsFor: waitsOf.get(t.id) ?? [],
    })),
  };
}

export interface TaskWorker {
  workerId: string;
  name: string;
  staffId: string;
  working: boolean;
}

/** The company's workers by name and staff ID (`project_task_workers`), or [] when refused. */
export async function loadTaskWorkers(
  supabase: Client,
  organisationId: string,
): Promise<TaskWorker[]> {
  const { data, error } = await supabase.rpc("project_task_workers", {
    p_organisation_id: organisationId,
  });
  if (error) {
    if (error.code === "42501" || error.code === "MLAR1") return [];
    throw new Error(`Could not read the workers (${error.code})`);
  }
  return (data ?? []).map((r) => ({
    workerId: r.worker_id,
    name: r.full_name,
    staffId: r.staff_id,
    working: r.working,
  }));
}

export interface MyTaskView {
  id: string;
  projectId: string;
  projectName: string;
  phaseName: string | null;
  title: string;
  notes: string | null;
  startDate: string | null;
  dueDate: string | null;
  priority: TaskPriority;
  status: TaskStatus;
  doneAt: string | null;
  /** True when the task names the person's worker record (the worker app's own task). */
  asWorker: boolean;
  /** How many tasks it still waits for. */
  waitingOn: number;
  checklist: ChecklistItemView[];
}

function toChecklist(value: Json): ChecklistItemView[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((v) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return [];
    const id = typeof v.id === "string" ? v.id : null;
    const label = typeof v.label === "string" ? v.label : null;
    return id && label ? [{ id, label, done: v.done === true }] : [];
  });
}

/** The signed-in person's own tasks (`my_project_tasks`): names only. */
export async function loadMyTasks(supabase: Client, organisationId: string): Promise<MyTaskView[]> {
  const { data, error } = await supabase.rpc("my_project_tasks", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read your tasks (${error.code})`);
  return (data ?? []).map((r) => ({
    id: r.task_id,
    projectId: r.project_id,
    projectName: r.project_name,
    phaseName: r.phase_name,
    title: r.title,
    notes: r.notes,
    startDate: r.start_date,
    dueDate: r.due_date,
    priority: isTaskPriority(r.priority) ? r.priority : "normal",
    status: isTaskStatus(r.status) ? r.status : "todo",
    doneAt: r.done_at,
    asWorker: r.as_worker,
    waitingOn: r.waiting_on,
    checklist: toChecklist(r.checklist),
  }));
}
