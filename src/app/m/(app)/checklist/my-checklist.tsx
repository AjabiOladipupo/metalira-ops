"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { FormAlert } from "@/components/form";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { myTaskWords, type MyChecklistTask } from "@/lib/checklists";
import { formatDate } from "@/lib/dates";
import { markOwnTaskAction } from "@/server/people/own-checklist-actions";

/**
 * One's own tasks as a new starter (slice 2.3), each with the button that does it. What the app can see for
 * itself has no tick to press; what they sent says somebody is checking it, so nobody sends it twice.
 */
export function MyChecklistView({
  tasks,
  today,
  hrefs = {},
}: {
  tasks: readonly MyChecklistTask[];
  today: string;
  /** Where a worker app page lives for a manager linked to their own record; null: not there for them. */
  hrefs?: Readonly<Record<string, string | null>>;
}) {
  if (tasks.length === 0) {
    return (
      <p className="m-0 text-[15px] text-fg-muted">Nothing to do. We&apos;ll say so on Home.</p>
    );
  }
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="my-checklist">
      {tasks.map((t) => (
        <Task key={t.id} task={t} today={today} hrefs={hrefs} />
      ))}
    </ul>
  );
}

function Task({
  task,
  today,
  hrefs,
}: {
  task: MyChecklistTask;
  today: string;
  hrefs: Readonly<Record<string, string | null>>;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | undefined>();
  const [pending, start] = useTransition();
  const words = myTaskWords(task);
  const place = words.action ? (/^\/m\/(letters|me\/\w+)/.exec(words.action.href)?.[0] ?? "") : "";
  const moved = place in hrefs ? hrefs[place] : undefined;
  const href = moved === null ? null : (words.action?.href.replace(place, moved ?? place) ?? null);
  function mark(done: boolean) {
    setError(undefined);
    start(async () => {
      try {
        const result = await markOwnTaskAction({ taskId: task.id, done });
        if (!result.ok) return setError(result.message);
        router.refresh();
      } catch {
        setError("That was not saved. Check your connection and try again.");
      }
    });
  }
  return (
    <li
      className="flex flex-col gap-3 rounded-xl border border-line px-4 py-3"
      data-state={task.state}
    >
      <span className="flex min-w-0 flex-col gap-1">
        <span className="text-[15px] font-semibold break-words">{words.title}</span>
        {task.state === "done" ? (
          <Status tone="done">
            {task.by && !task.by_me ? `Done, ticked by ${task.by}` : "Done"}
          </Status>
        ) : task.state === "sent" ? (
          <Status tone="partial">Sent. Somebody is checking it</Status>
        ) : (
          <Status tone={task.due_on < today ? "action" : "pending"}>
            {task.due_on < today ? "Was due" : "By"} {formatDate(task.due_on)}
          </Status>
        )}
        {task.state === "open" && words.waiting ? (
          <span className="text-sm text-fg-muted">{words.waiting}</span>
        ) : null}
      </span>
      {task.state === "open" && words.action && href ? (
        <Button asChild className="h-12 rounded-lg">
          <Link href={href}>{words.action.label}</Link>
        </Button>
      ) : null}
      {task.check === null && task.state === "open" ? (
        <Button
          type="button"
          variant="outline"
          className="h-12 rounded-lg"
          disabled={pending}
          aria-label={`I have done this: ${task.title}`}
          onClick={() => mark(true)}
        >
          {pending ? "Saving…" : "I have done this"}
        </Button>
      ) : null}
      {task.check === null && task.state === "done" && task.by_me ? (
        <Button
          type="button"
          variant="ghost"
          className="h-11 rounded-lg"
          disabled={pending}
          aria-label={`Not done yet: ${task.title}`}
          onClick={() => mark(false)}
        >
          Not done yet
        </Button>
      ) : null}
      <FormAlert message={error} />
    </li>
  );
}
