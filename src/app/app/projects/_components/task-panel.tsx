"use client";

import Link from "next/link";
import { useEffect, useId, useState } from "react";

import { SelectField } from "@/components/form";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { TASK_PRIORITIES, TASK_PRIORITY_LABELS, type TaskStatus } from "@/lib/project-tasks";
import { isTaskOverdue } from "@/lib/projects";

import {
  ChecklistAddForm,
  ChecklistRemoveButton,
  ChecklistTick,
  DependencyAddForm,
  DependencyRemoveButton,
} from "./plan-forms";
import {
  AssigneeControl,
  DueControl,
  StatusControl,
  type BoardPerson,
  type BoardTask,
} from "./task-controls";

/**
 * One task in a side panel (slice PJ.S, owner 17 Dec 2026): a drawer on the right on a computer,
 * a bottom sheet on a phone. Title, status, who it's for, due date and description change in
 * place (Enter or leaving the field saves the title; leaving the box saves the description). On
 * Advanced, the checklist and the tasks it waits for too. Esc or Back closes it.
 */

function useWide(): boolean {
  const [wide, setWide] = useState(true);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 640px)");
    const update = () => setWide(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return wide;
}

export function TaskPanel({
  task,
  onClose,
  projectId,
  people,
  phases,
  allTasks,
  today,
  advanced,
  canRun,
  mayChangeStatus,
  statuses,
  onStatus,
  onFields,
}: {
  task: BoardTask | null;
  onClose: () => void;
  projectId: string;
  people: BoardPerson[];
  phases: { value: string; label: string }[];
  allTasks: BoardTask[];
  today: string;
  advanced: boolean;
  canRun: boolean;
  mayChangeStatus: boolean;
  statuses: readonly TaskStatus[];
  onStatus: (status: TaskStatus) => void;
  onFields: (fields: Partial<BoardTask>) => void;
}) {
  const wide = useWide();
  const titleId = useId();
  const notesId = useId();
  const [title, setTitle] = useState(task?.title ?? "");
  const [notes, setNotes] = useState(task?.notes ?? "");
  // A different task, or a fresh read of this one, resets the fields.
  const shownKey = `${task?.id ?? ""}|${task?.title ?? ""}|${task?.notes ?? ""}`;
  const [seenKey, setSeenKey] = useState(shownKey);
  if (seenKey !== shownKey) {
    setSeenKey(shownKey);
    setTitle(task?.title ?? "");
    setNotes(task?.notes ?? "");
  }

  const saved = task !== null && !task.id.startsWith("new-");
  const titleOf = new Map(allTasks.map((t) => [t.id, t.title]));

  return (
    <Sheet open={task !== null} onOpenChange={(open) => (open ? null : onClose())}>
      <SheetContent
        side={wide ? "right" : "bottom"}
        className="gap-0 overflow-y-auto p-0 data-[side=bottom]:max-h-[92dvh] data-[side=bottom]:rounded-t-xl data-[side=right]:w-full data-[side=right]:rounded-none data-[side=right]:sm:max-w-lg"
        data-testid="task-panel"
        tabIndex={-1}
        // Opening shows the task without selecting its name; focus stays in the panel.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement | null)?.focus();
        }}
      >
        {task ? (
          <>
            <SheetHeader className="border-b border-line px-5 py-4 pr-14">
              <SheetTitle className="sr-only">{task.title}</SheetTitle>
              <SheetDescription className="sr-only">
                The task&apos;s status, who it&apos;s for, its due date and description.
              </SheetDescription>
              {canRun ? (
                <>
                  <label htmlFor={titleId} className="sr-only">
                    Task name
                  </label>
                  <input
                    data-kept
                    id={titleId}
                    value={title}
                    maxLength={160}
                    onChange={(e) => setTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    }}
                    onBlur={() => {
                      const next = title.trim();
                      if (next.length >= 2 && next !== task.title && saved)
                        onFields({ title: next });
                      else setTitle(task.title);
                    }}
                    className="-mx-2 h-11 rounded-lg border border-transparent bg-transparent px-2 font-display text-xl font-semibold hover:border-line focus-visible:border-line"
                    data-testid="task-panel-title"
                  />
                </>
              ) : (
                <p className="m-0 font-display text-xl font-semibold break-words">{task.title}</p>
              )}
            </SheetHeader>
            <div className="flex flex-col gap-5 px-5 py-5">
              <dl className="m-0 grid grid-cols-[7rem_1fr] items-center gap-x-3 gap-y-1 text-sm">
                <dt className="text-fg-muted">Status</dt>
                <dd className="m-0">
                  <StatusControl
                    status={task.status}
                    statuses={statuses}
                    disabled={!mayChangeStatus || !saved}
                    onChange={onStatus}
                    label={task.title}
                  />
                </dd>
                <dt className="text-fg-muted">Who it&apos;s for</dt>
                <dd className="m-0">
                  <AssigneeControl
                    value={task.assignee}
                    people={people}
                    disabled={!canRun || !saved}
                    onChange={(v) => onFields({ assignee: v })}
                    label={task.title}
                    showName
                  />
                </dd>
                <dt className="text-fg-muted">Due</dt>
                <dd className="m-0">
                  <DueControl
                    value={task.dueDate}
                    overdue={isTaskOverdue({ ...task, assigneeMembershipId: null }, today)}
                    disabled={!canRun || !saved}
                    onChange={(v) => onFields({ dueDate: v })}
                    label={task.title}
                  />
                </dd>
                {advanced ? (
                  <>
                    <dt className="text-fg-muted">Priority</dt>
                    <dd className="m-0">
                      {canRun && saved ? (
                        <select
                          data-kept
                          aria-label="Priority"
                          value={task.priority}
                          onChange={(e) =>
                            onFields({ priority: e.target.value as BoardTask["priority"] })
                          }
                          className="h-11 rounded-lg border border-line bg-background px-2 text-sm"
                        >
                          {TASK_PRIORITIES.map((p) => (
                            <option key={p} value={p}>
                              {TASK_PRIORITY_LABELS[p]}
                            </option>
                          ))}
                        </select>
                      ) : (
                        TASK_PRIORITY_LABELS[task.priority]
                      )}
                    </dd>
                  </>
                ) : null}
              </dl>

              {advanced && phases.length > 0 && canRun && saved ? (
                <SelectField
                  label="Stage"
                  name="phaseId"
                  value={task.phaseId ?? ""}
                  onChange={(e) => onFields({ phaseId: e.target.value || null })}
                  placeholder="No stage"
                  options={phases}
                />
              ) : null}

              <div className="flex flex-col gap-1.5">
                <label htmlFor={notesId} className="text-[13px] font-medium">
                  Description
                </label>
                {canRun && saved ? (
                  <textarea
                    data-kept
                    id={notesId}
                    rows={4}
                    maxLength={1000}
                    value={notes}
                    placeholder="Add details, or leave it empty."
                    onChange={(e) => setNotes(e.target.value)}
                    onBlur={() => {
                      const next = notes.trim();
                      if (next !== (task.notes ?? "")) onFields({ notes: next || null });
                    }}
                    className="w-full min-w-0 rounded-lg border border-line bg-background px-3 py-2.5 text-[15px]"
                    data-testid="task-panel-notes"
                  />
                ) : (
                  <p
                    id={notesId}
                    className="m-0 text-sm break-words whitespace-pre-line text-fg-muted"
                  >
                    {task.notes ?? "No description."}
                  </p>
                )}
              </div>

              {/* Security review L1, L2: in Simple, a checklist or a "Waits for" left from Advanced
                  still shows (ticks and removals work); adding them is Advanced only. */}
              {saved && (advanced || task.checklist.length > 0) ? (
                <section aria-label="Checklist" className="flex flex-col gap-2">
                  <h3 className="m-0 text-sm font-semibold">
                    Checklist
                    {task.checklist.length > 0
                      ? ` · ${task.checklist.filter((i) => i.done).length} of ${task.checklist.length} done`
                      : ""}
                  </h3>
                  {task.checklist.length === 0 ? (
                    <p className="m-0 text-sm text-fg-muted">No checklist.</p>
                  ) : (
                    <ul className="m-0 flex list-none flex-col gap-1 p-0">
                      {task.checklist.map((item) => (
                        <li key={item.id} className="flex items-center justify-between gap-2">
                          <ChecklistTick
                            projectId={projectId}
                            itemId={item.id}
                            label={item.label}
                            done={item.done}
                            disabled={!mayChangeStatus}
                          />
                          {canRun && advanced ? (
                            <ChecklistRemoveButton
                              projectId={projectId}
                              taskId={task.id}
                              itemId={item.id}
                              label={item.label}
                            />
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                  {canRun && advanced ? (
                    <ChecklistAddForm projectId={projectId} taskId={task.id} />
                  ) : null}
                </section>
              ) : null}

              {saved && (advanced || task.waitsFor.length > 0) ? (
                <section aria-label="Waits for" className="flex flex-col gap-2">
                  <h3 className="m-0 text-sm font-semibold">Waits for</h3>
                  {!advanced ? (
                    <p className="m-0 text-sm text-fg-muted" data-testid="waits-for-note">
                      This task can&apos;t be marked done until these are done. Remove one if it no
                      longer matters.
                    </p>
                  ) : null}
                  {task.waitsFor.length === 0 ? (
                    <p className="m-0 text-sm text-fg-muted">Nothing. It can start any time.</p>
                  ) : (
                    <ul className="m-0 flex list-none flex-col gap-1 p-0">
                      {task.waitsFor.map((id) => (
                        <li key={id} className="flex items-center justify-between gap-2 text-sm">
                          <span className="min-w-0 break-words">{titleOf.get(id) ?? "A task"}</span>
                          {canRun ? (
                            <DependencyRemoveButton
                              projectId={projectId}
                              taskId={task.id}
                              dependsOnTaskId={id}
                              label={titleOf.get(id) ?? "the task"}
                            />
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                  {canRun && advanced ? (
                    <DependencyAddForm
                      projectId={projectId}
                      taskId={task.id}
                      tasks={allTasks
                        .filter(
                          (t) =>
                            t.id !== task.id &&
                            !task.waitsFor.includes(t.id) &&
                            !t.id.startsWith("new-"),
                        )
                        .map((t) => ({ value: t.id, label: t.title }))}
                    />
                  ) : null}
                </section>
              ) : null}

              {saved ? (
                <p className="m-0 text-sm">
                  <Link href={`/app/projects/${projectId}/tasks/${task.id}`}>Open as a page</Link>
                </p>
              ) : null}
            </div>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
