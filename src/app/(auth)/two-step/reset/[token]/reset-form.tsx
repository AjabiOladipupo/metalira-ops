"use client";

import { useActionState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { keepForm } from "@/lib/keep-form";
import { resetLinkAction } from "@/server/identity/two-step-reset-actions";

export function ResetLinkForm({ token, step }: { token: string; step: "confirm" | "cancel" }) {
  const [state, action] = useActionState(resetLinkAction, null);
  if (state?.ok) {
    return (
      <p role="status" className="m-0 text-[15px] font-medium" data-testid="two-step-reset-done">
        {state.message}
      </p>
    );
  }
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-3">
      <input type="hidden" name="token" value={token} />
      <FormAlert message={state?.message} />
      <SubmitButton pendingLabel="One moment…" size="lg">
        {step === "confirm" ? "Confirm the reset" : "Stop the reset"}
      </SubmitButton>
    </form>
  );
}
