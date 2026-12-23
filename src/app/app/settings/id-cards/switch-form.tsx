"use client";

import { useActionState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { setIdCardsAction } from "@/server/people/id-card-actions";
import { keepForm } from "@/lib/keep-form";

export function IdCardSwitch({ enabled }: { enabled: boolean }) {
  const [state, submit] = useActionState(setIdCardsAction, null);
  return (
    <form
      action={submit}
      onReset={keepForm(state)}
      className="flex flex-col gap-3"
      data-testid="id-card-switch"
    >
      <input type="hidden" name="enabled" value={enabled ? "off" : "on"} />
      <SubmitButton pendingLabel="Saving…" className="w-auto self-start px-5">
        {enabled ? "Turn ID cards off" : "Turn ID cards on"}
      </SubmitButton>
      <FormAlert message={state?.ok === false ? state.message : undefined} />
      {state?.ok ? (
        <p role="status" className="m-0 text-sm">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
