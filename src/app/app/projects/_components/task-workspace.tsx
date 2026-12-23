"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type KeyboardEvent,
} from "react";
import { ChevronDown, ChevronRight, MoreHorizontal, Plus } from "lucide-react";

import { StatusDot } from "@/components/status";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/dates";
import { ASSIGNEE_TASK_STATUSES, TASK_STATUSES, type TaskStatus } from "@/lib/project-tasks";
import {
  TASK_FILTERS,
  TASK_FILTER_LABELS,
  TASK_GROUPS,
  filterTasks,
  isTaskOverdue,
  sortTasksForList,
  taskGroupOf,
  type TaskFilter,
  type TaskGroupKey,
} from "@/lib/projects";
import { cn } from "@/lib/utils";
import {
  quickAddTaskAction,
  quickSaveTaskAction,
  quickTaskStatusAction,
  type QuickResult,
} from "@/server/projects/simple-actions";

import {
  Avatar,
  AssigneeControl,
  DueControl,
  StatusControl,
  type BoardPerson,
  type BoardTask,
} from "./task-controls";
import { TaskPanel } from "./task-panel";

export type { BoardPerson, BoardTask } from "./task-controls";

/**
 * A project's tasks (slice PJ.S, owner 17 Dec 2026: "kind of like ClickUp, but our design system
 * and colours"; docs/PHASE_8.md "What PJ.S built"): a list grouped by status with collapsible
 * groups and an inline "+ Add task" row in each, or a board of status columns (drag a card, or use
 * its status menu). Each row's status, who it's for and due date change in place; a click on a
 * task opens it in a side panel, kept in the address (?task=<id>) so it can be shared and Back
 * closes it. Changes show at once and roll back with a quiet message if the server refuses them;
 * every write goes through the screens' own `mutate()` specs.
 */

export type TaskView = "list" | "board";

export interface TaskWorkspaceProps {
  projectId: string;
  tasks: BoardTask[];
  people: BoardPerson[];
  /** Advanced: the project's stages, for the panel's Stage picker. */
  phases: { value: string; label: string }[];
  today: string;
  /** The reader as an assignee value ("m:<membership id>"), for Mine and their own tasks. */
  me: string | null;
  canRun: boolean;
  closed: boolean;
  advanced: boolean;
  view: TaskView;
  filter: TaskFilter;
}

const ROW_FOCUS = "[data-row-focus]";

/** "+ Add task" at the foot of a group or a column: Enter saves and keeps the field for the next. */
function AddTaskRow({
  label,
  onAdd,
}: {
  label: string;
  onAdd: (title: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  async function save() {
    const text = title.trim();
    if (text.length < 2 || saving) return;
    setSaving(true);
    const ok = await onAdd(text);
    setSaving(false);
    if (ok) {
      setTitle("");
      input.current?.focus();
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-sm text-fg-muted hover:bg-surface hover:text-foreground"
        data-testid="add-task-row"
      >
        <Plus className="size-4" aria-hidden /> Add task
        <span className="sr-only"> to {label}</span>
      </button>
    );
  }
  return (
    <div className="flex items-center gap-2 px-1">
      <input
        data-kept
        ref={input}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void save();
          } else if (e.key === "Escape") {
            e.preventDefault();
            setTitle("");
            setOpen(false);
          }
        }}
        maxLength={160}
        placeholder="Task name, then Enter"
        aria-label={`New task in ${label}`}
        className="h-11 min-w-0 flex-1 rounded-lg border border-line bg-background px-3 text-[15px]"
        data-testid="add-task-input"
        readOnly={saving}
        aria-busy={saving || undefined}
      />
      <Button type="button" variant="ghost" className="h-11" onClick={() => setOpen(false)}>
        Cancel
      </Button>
    </div>
  );
}

export function TaskWorkspace(props: TaskWorkspaceProps) {
  const { projectId, people, today, me, canRun, closed, advanced, view, filter } = props;
  const [patches, setPatches] = useState<Record<string, Partial<BoardTask>>>({});
  const [added, setAdded] = useState<BoardTask[]>([]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ done: false });
  const [notice, setNotice] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const [dragging, setDragging] = useState<string | null>(null);
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const pushed = useRef(false);

  // The server's rows are the truth: a fresh read drops what was shown ahead of it.
  const [base, setBase] = useState(props.tasks);
  if (base !== props.tasks) {
    setBase(props.tasks);
    setPatches({});
    setAdded([]);
  }
  const seq = useRef(0);

  const tasks = useMemo(() => {
    const merged = props.tasks.map((t) => ({ ...t, ...patches[t.id] }));
    const known = new Set(merged.map((t) => t.id));
    return [...merged, ...added.filter((a) => !known.has(a.id))];
  }, [props.tasks, patches, added]);

  const shown = sortTasksForList(
    filterTasks(
      tasks.map((t) => ({
        ...t,
        assigneeMembershipId: t.assignee?.startsWith("m:") ? t.assignee.slice(2) : null,
      })),
      filter,
      { membershipId: me?.startsWith("m:") ? me.slice(2) : null, today },
    ),
  );

  const selectedId = searchParams.get("task");
  const selected = selectedId ? (tasks.find((t) => t.id === selectedId) ?? null) : null;

  const urlWith = useCallback(
    (taskId: string | null) => {
      const params = new URLSearchParams(searchParams.toString());
      if (taskId) params.set("task", taskId);
      else params.delete("task");
      const qs = params.toString();
      return `${pathname}${qs ? `?${qs}` : ""}`;
    },
    [pathname, searchParams],
  );

  const openTask = (taskId: string) => {
    pushed.current = true;
    window.history.pushState(null, "", urlWith(taskId));
  };
  const closeTask = () => {
    if (pushed.current) {
      pushed.current = false;
      window.history.back();
    } else {
      window.history.replaceState(null, "", urlWith(null));
    }
  };

  const mayChangeStatus = (t: BoardTask) =>
    !closed && (canRun || (me !== null && t.assignee === me));
  const statusesFor = (t: BoardTask): readonly TaskStatus[] =>
    canRun
      ? TASK_STATUSES
      : ASSIGNEE_TASK_STATUSES.includes(t.status)
        ? ASSIGNEE_TASK_STATUSES
        : [t.status, ...ASSIGNEE_TASK_STATUSES];

  function rollback(taskId: string, before: Partial<BoardTask>, message: string) {
    setPatches((p) => ({ ...p, [taskId]: { ...p[taskId], ...before } }));
    setNotice(`Not saved: ${message}`);
  }

  function changeStatus(task: BoardTask, status: TaskStatus) {
    if (status === task.status) return;
    const before = { status: task.status };
    setNotice(null);
    setPatches((p) => ({ ...p, [task.id]: { ...p[task.id], status } }));
    startTransition(async () => {
      const result = await quickTaskStatusAction({ projectId, taskId: task.id, status }).catch(
        (): QuickResult => ({ ok: false, message: "Check your connection and try again." }),
      );
      if (!result.ok) rollback(task.id, before, result.message);
      else if (result.updatedAt) {
        const updatedAt = result.updatedAt;
        setPatches((p) => ({ ...p, [task.id]: { ...p[task.id], updatedAt } }));
      }
    });
  }

  /** Saves the whole task with some fields changed (who it's for, due date, title, notes, stage). */
  function saveFields(task: BoardTask, fields: Partial<BoardTask>) {
    const before: Partial<BoardTask> = {};
    for (const k of Object.keys(fields) as (keyof BoardTask)[]) {
      (before as Record<string, unknown>)[k] = task[k];
    }
    const next = { ...task, ...fields };
    setNotice(null);
    setPatches((p) => ({ ...p, [task.id]: { ...p[task.id], ...fields } }));
    startTransition(async () => {
      const result = await quickSaveTaskAction({
        projectId,
        taskId: task.id,
        phaseId: next.phaseId ?? "",
        title: next.title,
        notes: next.notes ?? "",
        assignee: next.assignee ?? "",
        startDate: next.startDate ?? "",
        dueDate: next.dueDate ?? "",
        priority: next.priority,
        status: next.status,
        expectedUpdatedAt: task.updatedAt,
      }).catch((): QuickResult => ({ ok: false, message: "Check your connection and try again." }));
      if (!result.ok) rollback(task.id, before, result.message);
      else if (result.updatedAt) {
        const updatedAt = result.updatedAt;
        setPatches((p) => ({ ...p, [task.id]: { ...p[task.id], updatedAt } }));
      }
    });
  }

  async function addTask(group: TaskGroupKey, title: string): Promise<boolean> {
    const status = TASK_GROUPS.find((g) => g.key === group)!.addStatus as TaskStatus;
    seq.current += 1;
    const tempId = `new-${seq.current}`;
    // Shown last in its group until the server's row arrives.
    const now = "9999-12-31T00:00:00Z";
    setNotice(null);
    setAdded((a) => [
      ...a,
      {
        id: tempId,
        title,
        notes: null,
        phaseId: null,
        status,
        dueDate: null,
        startDate: null,
        priority: "normal",
        assignee: null,
        updatedAt: now,
        createdAt: now,
        checklist: [],
        waitsFor: [],
      },
    ]);
    const result = await quickAddTaskAction({ projectId, title, status }).catch(
      (): QuickResult => ({ ok: false, message: "Check your connection and try again." }),
    );
    if (!result.ok) {
      setAdded((a) => a.filter((t) => t.id !== tempId));
      setNotice(`Not saved: ${result.message}`);
      return false;
    }
    const id = result.id ?? tempId;
    setAdded((a) => a.map((t) => (t.id === tempId ? { ...t, id } : t)));
    return true;
  }

  function onListKeys(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const target = e.target as HTMLElement;
    if (!target.matches(ROW_FOCUS)) return;
    const rows = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(ROW_FOCUS));
    const at = rows.indexOf(target);
    const next = rows[at + (e.key === "ArrowDown" ? 1 : -1)];
    if (next) {
      e.preventDefault();
      next.focus();
    }
  }

  const personOf = (value: string | null) => people.find((p) => p.value === value) ?? null;
  const filterHref = (f: TaskFilter) => {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("task");
    if (f === "all") params.delete("tasks");
    else params.set("tasks", f);
    const qs = params.toString();
    return `${pathname}${qs ? `?${qs}` : ""}#tasks`;
  };

  const editable = canRun && !closed;

  return (
    <div className="flex flex-col gap-3" data-testid="task-workspace">
      <nav aria-label="Show tasks" className="flex flex-wrap gap-2">
        {TASK_FILTERS.map((f) => (
          <Link
            key={f}
            href={filterHref(f)}
            scroll={false}
            aria-current={f === filter ? "true" : undefined}
            className={cn(
              "inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium no-underline",
              f === filter
                ? "border-signal bg-signal/10 text-foreground hover:text-foreground"
                : "border-line text-foreground hover:bg-surface hover:text-foreground",
            )}
            data-testid={`task-filter-${f}`}
          >
            {TASK_FILTER_LABELS[f]}
          </Link>
        ))}
      </nav>

      <p
        role="status"
        aria-live="polite"
        className="m-0 min-h-5 text-sm text-fg-muted"
        data-testid="task-notice"
      >
        {notice}
      </p>

      {view === "board" ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3" data-testid="task-board">
          {TASK_GROUPS.map((group) => {
            const cards = shown.filter((t) => taskGroupOf(t.status) === group.key);
            return (
              <section
                key={group.key}
                aria-label={group.label}
                className={cn(
                  "flex min-w-0 flex-col gap-2 rounded-xl border border-line bg-surface/60 p-3 shadow-[var(--shadow-card)]",
                  dragging && "outline-1 outline-line outline-dashed",
                )}
                onDragOver={(e) => {
                  if (dragging) e.preventDefault();
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const task = tasks.find((t) => t.id === dragging);
                  setDragging(null);
                  if (task && taskGroupOf(task.status) !== group.key && mayChangeStatus(task)) {
                    changeStatus(task, group.addStatus as TaskStatus);
                  }
                }}
                data-testid="board-column"
              >
                <h3 className="m-0 flex items-center gap-2 text-sm font-semibold">
                  {group.label}
                  <span className="text-fg-muted tabular-nums">
                    {cards.length.toLocaleString("en-NG")}
                  </span>
                </h3>
                <ul className="m-0 flex list-none flex-col gap-2 p-0">
                  {cards.map((task) => (
                    <li
                      key={task.id}
                      draggable={mayChangeStatus(task)}
                      onDragStart={() => setDragging(task.id)}
                      onDragEnd={() => setDragging(null)}
                      className="flex flex-col gap-1 rounded-lg border border-line bg-background px-3 py-2 shadow-[var(--shadow-soft)]"
                      data-testid="board-card"
                    >
                      <button
                        type="button"
                        onClick={() => openTask(task.id)}
                        className="min-h-11 text-left font-medium break-words hover:text-signal"
                      >
                        {task.title}
                      </button>
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <StatusControl
                          status={task.status}
                          statuses={statusesFor(task)}
                          disabled={!mayChangeStatus(task)}
                          onChange={(s) => changeStatus(task, s)}
                          label={task.title}
                        />
                        <span className="inline-flex items-center gap-1">
                          {task.dueDate ? (
                            <span className="inline-flex items-center gap-1.5 text-xs">
                              {isTaskOverdue({ ...task, assigneeMembershipId: null }, today) ? (
                                <>
                                  <StatusDot tone="action" />
                                  <span className="font-semibold">Overdue</span>
                                </>
                              ) : null}
                              {formatDate(task.dueDate)}
                            </span>
                          ) : null}
                          <Avatar person={personOf(task.assignee)} size={24} />
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
                {editable ? (
                  <AddTaskRow label={group.label} onAdd={(title) => addTask(group.key, title)} />
                ) : null}
              </section>
            );
          })}
        </div>
      ) : (
        <div className="flex flex-col gap-4" onKeyDown={onListKeys} data-testid="task-list">
          {TASK_GROUPS.map((group) => {
            const rows = shown.filter((t) => taskGroupOf(t.status) === group.key);
            const isCollapsed = collapsed[group.key] === true;
            const headId = `group-${group.key}`;
            return (
              <section
                key={group.key}
                aria-labelledby={headId}
                className="flex flex-col rounded-xl border border-line bg-background shadow-[var(--shadow-card)]"
                data-testid="task-group"
                data-group={group.key}
              >
                <h3 id={headId} className="m-0">
                  <button
                    type="button"
                    aria-expanded={!isCollapsed}
                    onClick={() => setCollapsed((c) => ({ ...c, [group.key]: !isCollapsed }))}
                    className="flex min-h-11 w-full items-center gap-2 rounded-t-xl px-3 text-left text-sm font-semibold hover:bg-surface"
                  >
                    {isCollapsed ? (
                      <ChevronRight className="size-4" aria-hidden />
                    ) : (
                      <ChevronDown className="size-4" aria-hidden />
                    )}
                    {group.label}
                    <span
                      className="font-normal text-fg-muted tabular-nums"
                      data-testid="task-group-count"
                    >
                      {rows.length.toLocaleString("en-NG")}
                    </span>
                  </button>
                </h3>
                {isCollapsed ? null : (
                  <>
                    {rows.length > 0 ? (
                      <ul className="m-0 flex list-none flex-col p-0">
                        {rows.map((task) => {
                          const overdue = isTaskOverdue(
                            { ...task, assigneeMembershipId: null },
                            today,
                          );
                          return (
                            <li
                              key={task.id}
                              className="group flex flex-wrap items-center gap-x-3 gap-y-0 border-t border-line px-3 sm:flex-nowrap"
                              data-testid="task-row"
                            >
                              <button
                                type="button"
                                data-row-focus
                                onClick={() => openTask(task.id)}
                                className={cn(
                                  "min-h-11 min-w-0 flex-1 basis-full py-2 text-left break-words hover:text-signal sm:basis-auto",
                                  task.status === "done" &&
                                    "text-fg-muted line-through decoration-1",
                                )}
                              >
                                {task.title}
                              </button>
                              <span className="flex flex-wrap items-center gap-x-1 pb-1 sm:grid sm:shrink-0 sm:grid-cols-[9rem_2.75rem_14rem_2.75rem] sm:justify-items-start sm:pb-0">
                                <StatusControl
                                  status={task.status}
                                  statuses={statusesFor(task)}
                                  disabled={!mayChangeStatus(task)}
                                  onChange={(s) => changeStatus(task, s)}
                                  label={task.title}
                                />
                                <AssigneeControl
                                  value={task.assignee}
                                  people={people}
                                  disabled={!editable}
                                  onChange={(v) => saveFields(task, { assignee: v })}
                                  label={task.title}
                                />
                                <DueControl
                                  value={task.dueDate}
                                  overdue={overdue}
                                  disabled={!editable}
                                  onChange={(v) => saveFields(task, { dueDate: v })}
                                  label={task.title}
                                />
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="hidden size-11 sm:inline-flex sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100"
                                  aria-label={`Open ${task.title}`}
                                  onClick={() => openTask(task.id)}
                                >
                                  <MoreHorizontal className="size-4" aria-hidden />
                                </Button>
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                    {editable ? (
                      <div className="border-t border-line p-1">
                        <AddTaskRow
                          label={group.label}
                          onAdd={(title) => addTask(group.key, title)}
                        />
                      </div>
                    ) : rows.length === 0 ? (
                      <p className="m-0 border-t border-line px-3 py-3 text-sm text-fg-muted">
                        None.
                      </p>
                    ) : null}
                  </>
                )}
              </section>
            );
          })}
        </div>
      )}

      <TaskPanel
        task={selected}
        onClose={closeTask}
        projectId={projectId}
        people={people}
        phases={props.phases}
        allTasks={tasks}
        today={today}
        advanced={advanced}
        canRun={editable}
        mayChangeStatus={selected ? mayChangeStatus(selected) : false}
        statuses={selected ? statusesFor(selected) : TASK_STATUSES}
        onStatus={(s) => selected && changeStatus(selected, s)}
        onFields={(f) => selected && saveFields(selected, f)}
      />
    </div>
  );
}
