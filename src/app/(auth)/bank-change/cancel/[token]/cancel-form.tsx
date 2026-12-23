"use client";

import { useActionState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { cancelSoloBankChangeAction } from "@/server/billing/solo-bank-cancel-actions";
import { keepForm } from "@/lib/keep-form";

export function SoloCancelForm({ token }: { token: string }) {
  const [state, action] = useActionState(cancelSoloBankChangeAction, null);
  if (state?.ok) {
    return (
      <p role="status" className="m-0 text-[15px] font-medium" data-testid="solo-cancel-done">
        {state.message}
      </p>
    );
  }
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-3">
      <input type="hidden" name="token" value={token} />
      <p className="m-0 text-sm text-fg-muted">
        Cancelling keeps your current account on invoices and signs your Metalira Ops account out
        everywhere.
      </p>
      <FormAlert message={state && !state.ok ? state.message : undefined} />
      <SubmitButton pendingLabel="Cancelling…" size="lg">
        Cancel this change
      </SubmitButton>
    </form>
  );
}
