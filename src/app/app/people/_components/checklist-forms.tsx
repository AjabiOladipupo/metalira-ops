"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Field, FormAlert, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { MAX_CHECKLIST_NOTE } from "@/lib/checklists";
import {
  markChecklistTaskAction,
  startChecklistAction,
  stopChecklistAction,
  type ChecklistActionResult,
} from "@/server/people/checklist-actions";

function useSave() {
  const router = useRouter();
  const [error, setError] = useState<string | undefined>();
  const [pending, start] = useTransition();
  function save(run: () => Promise<ChecklistActionResult>, after?: () => void) {
    setError(undefined);
    start(async () => {
      try {
        const result = await run();
        if (!result.ok) return setError(result.message);
        after?.();
        router.refresh();
      } catch {
        setError("That was not saved. Check your connection and try again.");
      }
    });
  }
  return { save, error, pending };
}

/** What this manager may do with one task: tick, take back, say it doesn't apply, put it back. */
export function TaskButtons({
  taskId,
  title,
  state,
  checked,
  canTick,
  canSkip,
}: {
  taskId: string;
  title: string;
  state: "open" | "done" | "skipped" | "none" | "off" | "past";
  /** The app ticks it. */
  checked: boolean;
  canTick: boolean;
  canSkip: boolean;
}) {
  const { save, error, pending } = useSave();
  const [skipping, setSkipping] = useState(false);
  const mark = (how: string, note?: string) =>
    save(
      () => markChecklistTaskAction({ taskId, mark: how, note }),
      () => setSkipping(false),
    );
  const small = "h-11 rounded-lg";

  if (skipping) {
    return (
      <form
        noValidate
        aria-label={`Why "${title}" doesn't apply`}
        className="flex w-full flex-col gap-3 border-t border-line pt-3"
        onSubmit={(e) => {
          e.preventDefault();
          mark("skip", String(new FormData(e.currentTarget).get("note") ?? ""));
        }}
      >
        <Field
          label="Why it doesn't apply"
          name="note"
          autoFocus
          maxLength={MAX_CHECKLIST_NOTE}
          hint="Everybody who sees this task can read it."
        />
        <FormAlert message={error} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" className={small} disabled={pending}>
            {pending ? "Saving…" : "Save"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className={small}
            onClick={() => setSkipping(false)}
          >
            Cancel
          </Button>
        </div>
      </form>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {state === "open" && canTick ? (
          <Button
            type="button"
            variant="outline"
            className={small}
            disabled={pending}
            aria-label={`Mark "${title}" done`}
            onClick={() => mark("done")}
          >
            {pending ? "Saving…" : "Done"}
          </Button>
        ) : null}
        {state === "done" && !checked && canTick ? (
          <Button
            type="button"
            variant="ghost"
            className={small}
            disabled={pending}
            aria-label={`Take back "${title}"`}
            onClick={() => mark("not_done")}
          >
            Take back
          </Button>
        ) : null}
        {(state === "open" || state === "off") && canSkip ? (
          <Button
            type="button"
            variant="ghost"
            className={small}
            aria-label={`"${title}" doesn't apply`}
            onClick={() => setSkipping(true)}
          >
            Doesn&apos;t apply
          </Button>
        ) : null}
        {state === "skipped" && canSkip ? (
          <Button
            type="button"
            variant="ghost"
            className={small}
            disabled={pending}
            aria-label={`Put back "${title}"`}
            onClick={() => mark("not_skipped")}
          >
            Put back
          </Button>
        ) : null}
      </div>
      <FormAlert message={error} />
    </div>
  );
}

/** Starts one of the company's lists for somebody by hand. */
export function StartChecklistForm({
  workerId,
  templates,
  dateLabel,
  date,
}: {
  workerId: string;
  templates: readonly { id: string; name: string }[];
  dateLabel: string;
  /** The start date or last day, when it is recent enough to count from; else today. */
  date: string;
}) {
  const { save, error, pending } = useSave();
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <Button
        type="button"
        variant="outline"
        className="h-11 rounded-lg"
        onClick={() => setOpen(true)}
      >
        Start a list
      </Button>
    );
  }
  return (
    <form
      noValidate
      aria-label="Start a list"
      className="flex w-full flex-col gap-3 rounded-xl border border-line px-4 py-4"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        save(
          () =>
            startChecklistAction({
              workerId,
              templateId: f.get("templateId"),
              countsFrom: f.get("countsFrom"),
            }),
          () => setOpen(false),
        );
      }}
    >
      <div className="flex flex-wrap gap-3">
        <SelectField
          label="List"
          name="templateId"
          defaultValue={templates[0]?.id}
          options={templates.map((t) => ({ value: t.id, label: t.name }))}
          className="min-w-[220px]"
        />
        <Field label={dateLabel} name="countsFrom" type="date" defaultValue={date} />
      </div>
      <FormAlert message={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="h-11 rounded-lg" disabled={pending}>
          {pending ? "Starting…" : "Start the list"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="h-11 rounded-lg"
          onClick={() => setOpen(false)}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Stops a list with a reason. It stays on the page, closed. */
export function StopChecklistForm({ checklistId, name }: { checklistId: string; name: string }) {
  const { save, error, pending } = useSave();
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <Button
        type="button"
        variant="ghost"
        className="h-11 rounded-lg"
        aria-label={`Stop the list ${name}`}
        onClick={() => setOpen(true)}
      >
        Stop this list
      </Button>
    );
  }
  return (
    <form
      noValidate
      aria-label={`Stop the list ${name}`}
      className="flex w-full flex-col gap-3 border-t border-line pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        const reason = new FormData(e.currentTarget).get("reason");
        save(() => stopChecklistAction({ checklistId, reason }));
      }}
    >
      <Field
        label="Why are you stopping it?"
        name="reason"
        autoFocus
        maxLength={MAX_CHECKLIST_NOTE}
        hint="Everybody who sees this list can read it. It can't be opened again, but you can start a new one, and what was done is kept."
      />
      <FormAlert message={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="h-11 rounded-lg" disabled={pending}>
          {pending ? "Stopping…" : "Stop the list"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="h-11 rounded-lg"
          onClick={() => setOpen(false)}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
