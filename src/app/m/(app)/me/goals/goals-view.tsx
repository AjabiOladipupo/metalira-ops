"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Field, FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/dates";
import { GOAL_STATUS_WORDS } from "@/lib/goals";
import {
  ownGoalProgressAction,
  proposeGoalAction,
  withdrawGoalAction,
} from "@/server/people/own-goal-actions";
import type { MyGoal } from "@/server/people/goals-data";

type Outcome = { ok: true } | { ok: false; message: string };

function useSend() {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const [pending, start] = useTransition();
  function send(run: () => Promise<Outcome>, message: string, after?: () => void) {
    setError(undefined);
    setDone(undefined);
    start(async () => {
      try {
        const r = await run();
        if (!r.ok) return setError(r.message);
        after?.();
        setDone(message);
        router.refresh();
      } catch {
        setError("That was not sent. Check your connection and try again.");
      }
    });
  }
  return { send, error, done, pending };
}

const Done = ({ message }: { message?: string }) =>
  message ? (
    <p role="status" className="m-0 text-sm">
      {message}
    </p>
  ) : null;

function GoalCard({ goal }: { goal: MyGoal }) {
  const { send, error, done, pending } = useSend();
  return (
    <li className="flex flex-col gap-2 rounded-xl border border-line p-4">
      <span className="text-[15px] font-semibold">{goal.title}</span>
      <span className="text-sm text-fg-muted tabular-nums">
        {GOAL_STATUS_WORDS[goal.status]}. Due {formatDate(goal.dueOn)}
        {goal.status === "active" || goal.status === "done" ? `. ${goal.progress}% along` : ""}
      </span>
      {goal.description ? <span className="text-sm">{goal.description}</span> : null}
      {goal.reason ? <span className="text-sm">Why: {goal.reason}</span> : null}
      {goal.lastNote ? <span className="text-sm">Last note: {goal.lastNote}</span> : null}
      {goal.status === "active" ? (
        <form
          noValidate
          aria-label={`Progress on ${goal.title}`}
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const f = Object.fromEntries(new FormData(form));
            send(
              () => ownGoalProgressAction({ ...f, goalId: goal.id }),
              "Saved.",
              () => form.reset(),
            );
          }}
        >
          <Field
            label="How far along (0 to 100%)"
            name="progress"
            type="number"
            inputMode="numeric"
            min={0}
            max={100}
          />
          <Field label="Note (optional)" name="note" maxLength={500} />
          <Button type="submit" className="h-11 rounded-lg" disabled={pending}>
            {pending ? "Saving…" : "Save progress"}
          </Button>
        </form>
      ) : null}
      {goal.status === "proposed" ? (
        <Button
          type="button"
          variant="outline"
          className="h-11 self-start rounded-lg"
          disabled={pending}
          onClick={() => send(() => withdrawGoalAction({ goalId: goal.id }), "Taken back.")}
        >
          Take it back
        </Button>
      ) : null}
      <FormAlert message={error} />
      <Done message={done} />
    </li>
  );
}

export function MyGoalsView({ goals }: { goals: MyGoal[] }) {
  const { send, error, done, pending } = useSend();
  return (
    <div className="flex flex-col gap-5">
      {goals.length === 0 ? (
        <p className="m-0 text-[15px]">You have no goals yet. You can propose one below.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0" data-testid="my-goals">
          {goals.map((g) => (
            <GoalCard key={g.id} goal={g} />
          ))}
        </ul>
      )}
      <form
        noValidate
        aria-label="Propose a goal"
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const f = Object.fromEntries(new FormData(form));
          send(
            () => proposeGoalAction(f),
            "Sent. It waits for approval.",
            () => form.reset(),
          );
        }}
      >
        <h2 className="m-0 text-base font-bold">Propose a goal</h2>
        <Field label="Goal" name="title" maxLength={150} />
        <Field label="More about it (optional)" name="description" maxLength={1000} />
        <Field label="Due" name="dueOn" type="date" />
        <FormAlert message={error} />
        <Done message={done} />
        <Button type="submit" className="h-11 rounded-lg" disabled={pending}>
          {pending ? "Sending…" : "Send for approval"}
        </Button>
      </form>
    </div>
  );
}
