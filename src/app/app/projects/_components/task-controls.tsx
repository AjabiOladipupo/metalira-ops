"use client";

import { useId } from "react";
import { ChevronDown, UserRound } from "lucide-react";

import { StatusDot } from "@/components/status";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatDate } from "@/lib/dates";
import {
  TASK_STATUS_LABELS,
  TASK_STATUS_TONES,
  type TaskPriority,
  type TaskStatus,
} from "@/lib/project-tasks";
import { initialsOf } from "@/lib/projects";
import { PhotoFace } from "@/components/profile-photo";
import { cn } from "@/lib/utils";

/**
 * The task list's in-place controls (slice PJ.S): status (a word and its dot, never colour alone),
 * who it's for (a worker's avatar or a manager's initials) and the due date (overdue said in
 * words with the signal dot). Each is a 44px target and works by keyboard.
 */

export interface BoardTask {
  id: string;
  title: string;
  notes: string | null;
  phaseId: string | null;
  status: TaskStatus;
  dueDate: string | null;
  startDate: string | null;
  priority: TaskPriority;
  /** "m:<membership id>", "w:<worker id>" or null. */
  assignee: string | null;
  updatedAt: string;
  createdAt: string;
  checklist: { id: string; label: string; done: boolean }[];
  waitsFor: string[];
}

export interface BoardPerson {
  /** "m:<membership id>" or "w:<worker id>". */
  value: string;
  label: string;
  /** A worker's avatar (a data URI made on the server); managers show initials. */
  avatar: string | null;
  /** Their profile picture, a short-lived link, shown before either. */
  photo?: string | null;
}

export function Avatar({ person, size = 28 }: { person: BoardPerson | null; size?: number }) {
  if (person?.photo) {
    return <PhotoFace src={person.photo} size={size} className="border border-line" />;
  }
  if (person?.avatar) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a small inline data URI made on the server
      <img
        src={person.avatar}
        alt=""
        width={size}
        height={size}
        className="shrink-0 rounded-full border border-line bg-white dark:invert"
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold",
        person
          ? "border-line bg-surface text-foreground"
          : "border-dashed border-fg-muted text-fg-muted",
      )}
      style={{ width: size, height: size }}
    >
      {person ? (
        initialsOf(person.label)
      ) : (
        // Nobody yet: a person outline in a dashed ring, so it reads as "assign", not as blank.
        <UserRound className="size-[60%]" strokeWidth={1.75} />
      )}
    </span>
  );
}

/** The status control: the word and its dot; a menu of statuses when the reader may change it. */
export function StatusControl({
  status,
  statuses,
  disabled,
  onChange,
  label,
}: {
  status: TaskStatus;
  statuses: readonly TaskStatus[];
  disabled: boolean;
  onChange: (next: TaskStatus) => void;
  /** The task's title, for the control's name. */
  label: string;
}) {
  const word = (
    <span className="inline-flex items-center gap-2 text-sm whitespace-nowrap">
      <StatusDot tone={TASK_STATUS_TONES[status]} />
      {TASK_STATUS_LABELS[status]}
    </span>
  );
  if (disabled) return <span className="inline-flex min-h-11 items-center">{word}</span>;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 hover:bg-surface"
          aria-label={`Status of ${label}: ${TASK_STATUS_LABELS[status]}. Change`}
          data-testid="task-status-control"
        >
          {word}
          <ChevronDown className="size-3.5 text-fg-muted" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuLabel>Status</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={status} onValueChange={(v) => onChange(v as TaskStatus)}>
          {statuses.map((s) => (
            <DropdownMenuRadioItem key={s} value={s} className="min-h-11">
              <StatusDot tone={TASK_STATUS_TONES[s]} />
              {TASK_STATUS_LABELS[s]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Who it's for: the avatar; a picker when the reader runs the project. */
export function AssigneeControl({
  value,
  people,
  disabled,
  onChange,
  label,
  showName = false,
}: {
  value: string | null;
  people: readonly BoardPerson[];
  disabled: boolean;
  onChange: (next: string | null) => void;
  label: string;
  showName?: boolean;
}) {
  const person = people.find((p) => p.value === value) ?? null;
  const name = person?.label ?? (value ? "Someone" : "Nobody yet");
  const face = (
    <span className="inline-flex items-center gap-2">
      <Avatar person={person} />
      <span className={cn("text-sm", showName ? "" : "sr-only", !person && "text-fg-muted")}>
        {name}
      </span>
    </span>
  );
  if (disabled) {
    return (
      <span className="inline-flex min-h-11 items-center" title={name}>
        {face}
      </span>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg px-1 hover:bg-surface"
          aria-label={person ? `Who ${label} is for: ${name}. Change` : `Assign ${label}`}
          title={person ? name : "Assign"}
          data-testid="task-assignee-control"
        >
          {face}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 overflow-y-auto">
        <DropdownMenuLabel>Who it&apos;s for</DropdownMenuLabel>
        <DropdownMenuItem className="min-h-11" onSelect={() => onChange(null)}>
          <Avatar person={null} size={24} /> Nobody yet
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {people.map((p) => (
          <DropdownMenuItem key={p.value} className="min-h-11" onSelect={() => onChange(p.value)}>
            <Avatar person={p} size={24} />
            <span className={cn(p.value === value && "font-semibold")}>{p.label}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The due date: words, overdue said in words with the signal dot; a date field to change it. */
export function DueControl({
  value,
  overdue,
  disabled,
  onChange,
  label,
}: {
  value: string | null;
  overdue: boolean;
  disabled: boolean;
  onChange: (next: string | null) => void;
  label: string;
}) {
  const id = useId();
  const words = value ? formatDate(value) : "Set date";
  return (
    <span className="inline-flex min-h-11 items-center gap-2 text-sm">
      {overdue ? (
        <span className="inline-flex items-center gap-1.5 font-semibold" data-testid="task-overdue">
          <StatusDot tone="action" />
          Overdue
        </span>
      ) : null}
      {disabled ? (
        <span className={cn(!value && "text-fg-muted")}>{value ? words : "No date"}</span>
      ) : (
        // The date in our own words ("14 Nov 2026"); the browser's date field sits over it,
        // unseen, so a click or Enter opens its picker and typing still works.
        <span className="relative inline-flex h-11 min-w-[7.5rem] items-center rounded-lg border border-transparent px-2 hover:border-line has-[:focus-visible]:border-signal has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-signal">
          <span aria-hidden className={cn("whitespace-nowrap", !value && "text-fg-muted")}>
            {words}
          </span>
          <label htmlFor={id} className="sr-only">
            Due date of {label}
          </label>
          <input
            data-kept
            id={id}
            type="date"
            value={value ?? ""}
            onChange={(e) => onChange(e.target.value || null)}
            onClick={(e) => {
              try {
                e.currentTarget.showPicker();
              } catch {
                // Older browsers open it themselves.
              }
            }}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            data-testid="task-due-control"
          />
        </span>
      )}
    </span>
  );
}
