"use client";

import { useActionState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { acceptReviewAction } from "@/server/projects/review-accept-actions";
import { keepForm } from "@/lib/keep-form";

export function ReviewAcceptForm({ token }: { token: string }) {
  const [state, action] = useActionState(acceptReviewAction, null);
  if (state?.ok) {
    return (
      <p role="status" className="m-0 text-[15px] font-medium" data-testid="review-accept-done">
        {state.message}
      </p>
    );
  }
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-3">
      <input type="hidden" name="token" value={token} />
      <p className="m-0 text-sm text-fg-muted">
        Accepting tells the company you are satisfied with this phase. It can then invoice the
        milestone. If something is not right, don&apos;t accept: reply to the company instead.
      </p>
      <FormAlert message={state && !state.ok ? state.message : undefined} />
      <SubmitButton pendingLabel="Accepting…" size="lg">
        Accept this phase
      </SubmitButton>
    </form>
  );
}
