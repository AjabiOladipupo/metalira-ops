"use client";

import { useActionState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { keepForm } from "@/lib/keep-form";
import { expenseSettingsAction } from "@/server/people/expense-actions";

export function ExpenseSettingsForm({ enabled, limit }: { enabled: boolean; limit: string }) {
  const [state, action] = useActionState(expenseSettingsAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-4">
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-base font-semibold">
        <input
          type="checkbox"
          name="enabled"
          defaultChecked={enabled}
          className="size-[18px] accent-foreground"
        />
        Take expense claims in the app
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium">
        Finance approves too above (₦)
        <input
          name="limit"
          inputMode="decimal"
          required
          defaultValue={limit}
          className="h-11 rounded-lg border border-line bg-background px-3 text-base"
        />
        <span className="font-normal text-fg-muted">
          Enter 0 to have Finance approve every claim. It applies to claims sent from now on.
        </span>
      </label>
      <SubmitButton pendingLabel="Saving…">Save</SubmitButton>
      {state?.ok ? (
        <p role="status" className="m-0 text-sm font-medium">
          {state.message}
        </p>
      ) : (
        <FormAlert message={state?.message} />
      )}
    </form>
  );
}
