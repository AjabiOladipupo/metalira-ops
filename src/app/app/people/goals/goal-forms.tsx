"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Field, FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import type { Goal, GoalStep } from "@/lib/goals";
import {
  decideGoalAction,
  editGoalAction,
  goalProgressAction,
  setGoalAction,
} from "@/server/people/goal-actions";

type Outcome = { ok: boolean; message?: string };

function useSave() {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState<string>();
  const [pending, start] = useTransition();
  function save<R extends Outcome>(run: () => Promise<R>, after: (r: R) => string | void) {
    setError(undefined);
    setSaved(undefined);
    start(async () => {
      try {
        const r = await run();
        if (!r.ok) return setError(r.message);
        setSaved(after(r) || undefined);
        router.refresh();
      } catch {
        setError("That was not saved. Check your connection and try again.");
      }
    });
  }
  return { save, error, saved, pending };
}

const Saved = ({ message }: { message?: string }) =>
  message ? (
    <p role="status" className="m-0 text-sm">
      {message}
    </p>
  ) : null;

function GoalFields({ goal }: { goal?: Goal }) {
  return (
    <>
      <Field
        label="Goal"
        name="title"
        maxLength={150}
        defaultValue={goal?.title}
        hint="For example: cut late arrivals to 2 a month."
      />
      <Field
        label="More about it (optional)"
        name="description"
        maxLength={1000}
        defaultValue={goal?.description ?? ""}
      />
      <Field label="Due" name="dueOn" type="date" defaultValue={goal?.dueOn} />
    </>
  );
}

export function SetGoalForm({
  people,
}: {
  people: { id: string; name: string; staffId: string }[];
}) {
  const { save, error, saved, pending } = useSave();
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [find, setFind] = useState("");
  const shown = people
    .filter((p) => `${p.name} ${p.staffId}`.toLowerCase().includes(find.trim().toLowerCase()))
    .slice(0, 100);
  return (
    <form
      noValidate
      aria-label="Set a goal"
      className="flex w-full max-w-2xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const f = Object.fromEntries(new FormData(form));
        save(
          () => setGoalAction({ ...f, workerIds: [...chosen] }),
          (r) => {
            if (!r.ok) return;
            setChosen(new Set());
            form.reset();
            return `Set for ${r.added}. ${r.skipped} skipped (left, not yours, or at 20 open goals).`;
          },
        );
      }}
    >
      <GoalFields />
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="p-0 text-sm font-semibold">Who ({chosen.size} chosen)</legend>
        <Field
          label="Find by name or staff ID"
          value={find}
          onChange={(e) => setFind(e.target.value)}
        />
        <ul className="m-0 max-h-64 list-none overflow-y-auto rounded-lg border border-line p-0">
          {shown.map((p) => (
            <li key={p.id}>
              <label className="flex min-h-11 items-center gap-3 px-3">
                <input
                  type="checkbox"
                  checked={chosen.has(p.id)}
                  data-kept
                  onChange={(e) => {
                    const next = new Set(chosen);
                    if (e.target.checked) next.add(p.id);
                    else next.delete(p.id);
                    setChosen(next);
                  }}
                />
                <span>{p.name}</span>
                <span className="text-sm text-fg-muted">{p.staffId}</span>
              </label>
            </li>
          ))}
          {shown.length === 0 ? <li className="p-3 text-sm">Nobody matches.</li> : null}
        </ul>
      </fieldset>
      <FormAlert message={error} />
      <Saved message={saved} />
      <Button type="submit" className="h-11 self-start rounded-lg px-5" disabled={pending}>
        {pending ? "Saving…" : "Set the goal"}
      </Button>
    </form>
  );
}

/** What a manager does with one goal that isn't their own. */
export function DecideGoal({ goal }: { goal: Goal }) {
  const { save, error, pending } = useSave();
  const [asking, setAsking] = useState<GoalStep | null>(null);
  const [reason, setReason] = useState("");
  const decide = (step: GoalStep, why = "") =>
    save(
      () => decideGoalAction({ goalId: goal.id, step, reason: why, seen: goal.updatedAt }),
      () => {
        setAsking(null);
        setReason("");
      },
    );
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {goal.status === "proposed" ? (
          <>
            <Button
              type="button"
              className="h-11 rounded-lg"
              disabled={pending}
              onClick={() => decide("approve")}
            >
              Approve
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-11 rounded-lg"
              onClick={() => setAsking("decline")}
            >
              Turn down
            </Button>
          </>
        ) : (
          <>
            <Button
              type="button"
              className="h-11 rounded-lg"
              disabled={pending}
              onClick={() => decide("done")}
            >
              Mark done
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="h-11 rounded-lg"
              onClick={() => setAsking("drop")}
            >
              Drop
            </Button>
          </>
        )}
      </div>
      {asking ? (
        <form
          noValidate
          className="flex max-w-xl flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            decide(asking, reason);
          }}
        >
          <Field
            label="Why?"
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
            hint="The person can read this. No phone or ID numbers."
          />
          <Button type="submit" className="h-11 self-start rounded-lg" disabled={pending}>
            {asking === "drop" ? "Drop it" : "Turn it down"}
          </Button>
        </form>
      ) : null}
      <FormAlert message={error} />
    </div>
  );
}

export function GoalProgressForm({ goal }: { goal: Goal }) {
  const { save, error, saved, pending } = useSave();
  return (
    <form
      noValidate
      aria-label="Record progress"
      className="flex max-w-xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const f = Object.fromEntries(new FormData(event.currentTarget));
        save(
          () => goalProgressAction({ ...f, goalId: goal.id }),
          () => "Saved.",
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
        defaultValue={goal.progress}
      />
      <Field label="Note (optional)" name="note" maxLength={500} />
      <FormAlert message={error} />
      <Saved message={saved} />
      <Button type="submit" className="h-11 self-start rounded-lg" disabled={pending}>
        {pending ? "Saving…" : "Save progress"}
      </Button>
    </form>
  );
}

export function EditGoalForm({ goal }: { goal: Goal }) {
  const { save, error, saved, pending } = useSave();
  return (
    <form
      noValidate
      aria-label="Change the goal"
      className="flex max-w-xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const f = Object.fromEntries(new FormData(event.currentTarget));
        save(
          () => editGoalAction({ ...f, goalId: goal.id }),
          () => "Saved.",
        );
      }}
    >
      <GoalFields goal={goal} />
      <FormAlert message={error} />
      <Saved message={saved} />
      <Button
        type="submit"
        variant="outline"
        className="h-11 self-start rounded-lg"
        disabled={pending}
      >
        {pending ? "Saving…" : "Save changes"}
      </Button>
    </form>
  );
}
