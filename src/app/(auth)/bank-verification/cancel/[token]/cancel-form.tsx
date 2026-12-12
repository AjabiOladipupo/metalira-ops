"use client";

import { useActionState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { cancelBankVerificationAction } from "@/server/billing/bank-verification-cancel-actions";

export function VerificationCancelForm({ token }: { token: string }) {
  const [state, action] = useActionState(cancelBankVerificationAction, null);
  if (state?.ok) {
    return (
      <p
        role="status"
        className="m-0 text-[15px] font-medium"
        data-testid="verification-cancel-done"
      >
        {state.message}
      </p>
    );
  }
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="token" value={token} />
      <p className="m-0 text-sm text-fg-muted">
        Cancelling keeps the account unverified and signs that Metalira Ops account out everywhere.
      </p>
      <FormAlert message={state && !state.ok ? state.message : undefined} />
      <SubmitButton pendingLabel="Cancelling…" size="lg">
        Cancel this verification
      </SubmitButton>
    </form>
  );
}
