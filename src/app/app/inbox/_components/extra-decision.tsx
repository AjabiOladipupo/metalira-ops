"use client";

import { useActionState, useState } from "react";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { keepForm } from "@/lib/keep-form";
import { decideExtraAction } from "@/server/people/extra-approval-actions";

const INPUT = "min-h-11 w-full rounded-lg border border-line bg-background px-3 text-sm";

/** Slice 4.2a: approve or decline one request at the company's extra step. */
export function ExtraDecision({ kind, id }: { kind: "leave" | "expense"; id: string }) {
  const [state, action, pending] = useActionState(decideExtraAction, null);
  const [refusing, setRefusing] = useState(false);
  if (state?.ok) {
    return (
      <p role="status" className="m-0 text-sm font-medium">
        {state.message}
      </p>
    );
  }
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-3">
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="id" value={id} />
      {refusing ? (
        <label className="flex flex-col gap-1 text-sm font-medium">
          Why not
          <input
            name="reason"
            required
            maxLength={kind === "leave" ? 500 : 300}
            className={INPUT}
          />
        </label>
      ) : kind === "expense" ? (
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
          disabled={pending}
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
      <FormAlert message={state?.message} />
    </form>
  );
}
