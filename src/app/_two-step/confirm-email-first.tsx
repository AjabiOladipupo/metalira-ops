"use client";

import { useActionState } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import { keepForm } from "@/lib/keep-form";
import { emailCodeAction } from "@/server/identity/two-step-actions";

/**
 * Slice 2.6a: before two-step sign-in is switched on, a code sent to the person's own email. `children` (the
 * phone app's set-up) show once it is right. A password alone never gets past this.
 */
export function ConfirmEmailFirst({
  needed,
  email,
  children,
}: {
  needed: boolean;
  email: string;
  children: React.ReactNode;
}) {
  const [state, action] = useActionState(emailCodeAction, null);
  if (!needed || state?.confirmed) return children;
  return (
    <div className="flex max-w-md flex-col gap-4" data-testid="two-step-email-step">
      {state?.sent ? (
        <form action={action} onReset={keepForm(state)} className="flex flex-col gap-4" noValidate>
          <input type="hidden" name="intent" value="check" />
          <Field
            label="8-digit code from your email"
            name="emailCode"
            inputMode="numeric"
            autoComplete="off"
            maxLength={12}
            required
            hint={`We sent it to ${email}. It works for 30 minutes.`}
          />
          <FormAlert message={state.formError} />
          <SubmitButton pendingLabel="Checking…">Continue</SubmitButton>
        </form>
      ) : null}
      <form action={action} onReset={keepForm(state)} className="flex flex-col gap-3">
        {state?.sent ? null : (
          <p className="m-0 text-sm">
            First we check it&apos;s you: we email a code to{" "}
            <span className="font-medium">{email}</span>.
          </p>
        )}
        {state?.sent ? null : <FormAlert message={state?.formError} />}
        <SubmitButton pendingLabel="Sending…" className="w-auto self-start px-5">
          {state?.sent ? "Send a new code" : "Email me a code"}
        </SubmitButton>
      </form>
    </div>
  );
}
