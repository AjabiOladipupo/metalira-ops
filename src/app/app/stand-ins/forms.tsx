"use client";

import { useActionState, useState } from "react";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { keepForm } from "@/lib/keep-form";
import type { StandInItem } from "@/lib/stand-ins";
import {
  decideStandInAction,
  endStandInAction,
  setStandInAction,
} from "@/server/people/stand-in-actions";

const INPUT = "min-h-11 w-full rounded-lg border border-line bg-background px-3 text-sm";

export function NameStandIn({
  people,
  today,
}: {
  people: { id: string; name: string }[];
  today: string;
}) {
  const [state, action, pending] = useActionState(setStandInAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-3">
      <label className="flex flex-col gap-1 text-sm font-medium">
        Who stands in
        <select name="membershipId" required defaultValue="" data-kept className={INPUT}>
          <option value="" disabled>
            Choose a manager
          </option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <div className="flex flex-col gap-3 sm:flex-row">
        <label className="flex flex-1 flex-col gap-1 text-sm font-medium">
          From
          <input type="date" name="start" required min={today} className={INPUT} />
        </label>
        <label className="flex flex-1 flex-col gap-1 text-sm font-medium">
          To
          <input type="date" name="end" required min={today} className={INPUT} />
        </label>
      </div>
      <Button type="submit" disabled={pending} className="h-11 sm:self-start">
        Name stand-in
      </Button>
      <FormAlert message={state?.message} />
    </form>
  );
}

export function EndStandIn({ id }: { id: string }) {
  const [state, action, pending] = useActionState(endStandInAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-2">
      <input type="hidden" name="id" value={id} />
      <Button type="submit" variant="outline" disabled={pending} className="h-11 sm:self-start">
        End now
      </Button>
      <FormAlert message={state?.message} />
    </form>
  );
}

export function StandInDecision({ item }: { item: StandInItem }) {
  const [state, action, pending] = useActionState(decideStandInAction, null);
  const [refusing, setRefusing] = useState(false);
  if (state?.ok) {
    return (
      <p role="status" className="m-0 text-sm font-medium">
        {state.message}
      </p>
    );
  }
  const claim = item.kind === "claim" || item.kind === "extra_expense";
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-3">
      <input type="hidden" name="standInId" value={item.stand_in_id} />
      <input type="hidden" name="kind" value={item.kind} />
      <input type="hidden" name="id" value={item.id} />
      {refusing ? (
        <label className="flex flex-col gap-1 text-sm font-medium">
          Why not
          <input name="reason" required maxLength={claim ? 300 : 500} className={INPUT} />
        </label>
      ) : claim ? (
        <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            name="business"
            required
            className="size-[18px] accent-foreground"
          />
          It is a business expense and not more than the receipt
        </label>
      ) : null}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button
          type="submit"
          name="approve"
          value={refusing ? "false" : "true"}
          disabled={pending || (!refusing && !!item.waiting_for)}
          className="h-11"
        >
          {refusing ? "Decline" : "Approve"}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="h-11"
          onClick={() => setRefusing(!refusing)}
        >
          {refusing ? "Back" : "Decline"}
        </Button>
      </div>
      {item.waiting_for ? (
        <p className="m-0 text-sm font-medium">Waiting for {item.waiting_for} to approve first.</p>
      ) : null}
      <FormAlert message={state?.message} />
    </form>
  );
}
