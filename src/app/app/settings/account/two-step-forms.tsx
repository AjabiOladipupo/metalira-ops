"use client";

import { useActionState, useState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { CodeField } from "@/app/_two-step/code-again-field";
import { SetUpDevice } from "@/app/_two-step/set-up-device";
import { Button } from "@/components/ui/button";
import { keepForm } from "@/lib/keep-form";
import {
  removeDeviceAction,
  turnOffTwoStepAction,
  turnOnTwoStepAction,
  type TwoStepFormState,
} from "@/server/identity/two-step-actions";

export const SetUpDevicePanel = SetUpDevice;

type Action = (prev: TwoStepFormState, formData: FormData) => Promise<TwoStepFormState>;

/** A button that asks for a code before it does anything. */
function WithCode({
  action,
  open,
  submit,
  pending,
  note,
  fields = {},
  label,
  startOpen = false,
}: {
  action: Action;
  open: string;
  submit: string;
  pending: string;
  note?: string;
  fields?: Record<string, string>;
  /** The form's name for a screen reader, when `open` alone doesn't say which. */
  label?: string;
  startOpen?: boolean;
}) {
  const [shown, setShown] = useState(startOpen);
  const [state, run] = useActionState(action, null);
  if (state?.ok) {
    return (
      <p role="status" className="m-0 text-sm font-medium">
        {state.message}
      </p>
    );
  }
  if (!shown) {
    return (
      <Button
        type="button"
        variant="outline"
        className="h-11 self-start rounded-lg px-5"
        aria-label={label}
        onClick={() => setShown(true)}
      >
        {open}
      </Button>
    );
  }
  return (
    <form
      action={run}
      onReset={keepForm(state)}
      aria-label={label ?? open}
      className="flex w-full max-w-sm flex-col gap-3"
      noValidate
    >
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {note ? <p className="m-0 text-sm">{note}</p> : null}
      <CodeField />
      <FormAlert message={state?.formError} />
      <SubmitButton pendingLabel={pending} className="w-auto self-start px-5">
        {submit}
      </SubmitButton>
    </form>
  );
}

/** For a login that already has a phone app (a Metalira admin's). */
export function TurnOnForm() {
  return (
    <WithCode
      action={turnOnTwoStepAction}
      open="Turn on two-step sign-in"
      submit="Turn on"
      pending="Turning on…"
      note="You already have a phone app on this login. Type its code to use it here too."
      startOpen
    />
  );
}

export function TurnOffForm() {
  return (
    <WithCode
      action={turnOffTwoStepAction}
      open="Turn off two-step sign-in"
      submit="Turn off"
      pending="Turning off…"
      note="Your password alone will open the app again. Type a code to confirm it's you."
    />
  );
}

export function RemoveDeviceForm({ factorId, name }: { factorId: string; name: string }) {
  return (
    <WithCode
      action={removeDeviceAction}
      open="Remove"
      submit="Remove"
      pending="Removing…"
      note="Type a code from a phone app you are keeping."
      fields={{ factorId }}
      label={`Remove ${name}`}
    />
  );
}
