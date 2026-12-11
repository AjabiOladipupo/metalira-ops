"use client";

import { Check, Square } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { markMyTaskAction, tickMyChecklistItemAction } from "@/server/projects/my-task-actions";

/**
 * The worker's own task controls (slice 8.1, owner decision 2): "Mark done" or "Not done yet",
 * and the checklist tick boxes. The database checks the task is theirs (MLPT6) and that it isn't
 * waiting for another task (MLPT5); its words come back as the message.
 */
export function MarkDoneButton({
  taskId,
  done,
  title,
  waiting,
}: {
  taskId: string;
  done: boolean;
  title: string;
  /** The task still waits for another one: "Mark done" is refused until it is done. */
  waiting: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-1">
      <Button
        type="button"
        variant={done ? "outline" : "default"}
        disabled={pending || (!done && waiting)}
        className="h-12 rounded-xl text-base"
        aria-label={done ? `Mark ${title} not done yet` : `Mark ${title} done`}
        data-testid="my-task-done"
        onClick={() =>
          start(async () => {
            setMessage(null);
            const result = await markMyTaskAction({ taskId, done: !done });
            if (result.ok) router.refresh();
            else setMessage(result.message);
          })
        }
      >
        {pending ? "Saving…" : done ? "Not done yet" : "Mark done"}
      </Button>
      {message ? (
        <p role="alert" className="m-0 text-sm font-medium">
          {message}
        </p>
      ) : null}
    </div>
  );
}

export function MyChecklistTick({
  itemId,
  label,
  done,
  disabled,
}: {
  itemId: string;
  label: string;
  done: boolean;
  disabled: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        disabled={disabled || pending}
        aria-pressed={done}
        aria-label={`${label}: ${done ? "done, untick" : "not done, tick"}`}
        className="flex min-h-11 w-full min-w-0 items-center gap-3 rounded-lg px-1 text-left text-[15px] hover:bg-surface disabled:cursor-not-allowed"
        onClick={() =>
          start(async () => {
            setMessage(null);
            const result = await tickMyChecklistItemAction({ itemId, done: !done });
            if (result.ok) router.refresh();
            else setMessage(result.message);
          })
        }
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
      {message ? <span className="text-xs font-medium">{message}</span> : null}
    </div>
  );
}
