"use client";

import { useActionState } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import { keepForm } from "@/lib/keep-form";
import { addPayItemAction, retirePayItemAction } from "@/server/payroll/pay-item-actions";

export function AddAllowanceForm() {
  const [state, action] = useActionState(addPayItemAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-4">
      <h2 className="m-0 text-base font-semibold">Add an allowance</h2>
      <Field label="Name" name="name" required maxLength={40} autoComplete="off" />
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-base">
        <input type="checkbox" name="pensionable" className="size-[18px] accent-foreground" />
        Part of pensionable pay, because the contract says so
      </label>
      <SubmitButton pendingLabel="Saving…" className="w-auto self-start px-5">
        Add allowance
      </SubmitButton>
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

export function RetireAllowanceForm({
  itemId,
  name,
  retired,
}: {
  itemId: string;
  name: string;
  retired: boolean;
}) {
  const [state, action] = useActionState(retirePayItemAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col items-end gap-1">
      <input type="hidden" name="itemId" value={itemId} />
      <input type="hidden" name="retired" value={retired ? "false" : "true"} />
      <SubmitButton
        pendingLabel="Saving…"
        className="w-auto px-4"
        variant="outline"
      >
        {retired ? "Bring back" : "Retire"}
        <span className="sr-only"> {name}</span>
      </SubmitButton>
      {state && !state.ok ? <FormAlert message={state.message} /> : null}
    </form>
  );
}
