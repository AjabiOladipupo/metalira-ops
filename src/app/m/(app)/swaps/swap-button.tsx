"use client";

import { useActionState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { keepForm } from "@/lib/keep-form";
import type { WorkerActionState } from "@/server/workforce/action-state";
import {
  answerSwapAction,
  askForShiftAction,
  offerShiftAction,
  takeBackRequestAction,
  takeBackShiftAction,
} from "@/server/workforce/shift-swap-worker-actions";

const ACTIONS = {
  offer: offerShiftAction,
  takeBack: takeBackShiftAction,
  ask: askForShiftAction,
  answer: answerSwapAction,
  takeBackRequest: takeBackRequestAction,
};

/** One button that does one thing to a shift request; what the database says shows under it. */
export function SwapButton({
  act,
  fields,
  label,
  quiet = false,
}: {
  act: keyof typeof ACTIONS;
  fields: Record<string, string>;
  label: string;
  quiet?: boolean;
}) {
  const [state, action] = useActionState<WorkerActionState, FormData>(ACTIONS[act], null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex min-w-0 flex-1 flex-col gap-2">
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <SubmitButton size="lg" pendingLabel="Sending…" variant={quiet ? "outline" : undefined}>
        {label}
      </SubmitButton>
      {state?.ok ? (
        <p role="status" className="m-0 text-sm font-semibold">
          {state.message}
        </p>
      ) : (
        <FormAlert message={state?.message} />
      )}
    </form>
  );
}
