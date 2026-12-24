"use client";

import { useActionState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { ConfirmEmailFirst } from "@/app/_two-step/confirm-email-first";
import { CodeField } from "@/app/_two-step/code-again-field";
import { keepForm } from "@/lib/keep-form";
import { signOut } from "@/server/identity/actions";
import { notMyPhoneAction, signInCodeAction } from "@/server/identity/two-step-actions";

export function SignInCodeForm({ next }: { next: string }) {
  const [state, action] = useActionState(signInCodeAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-4" noValidate>
      <input type="hidden" name="next" value={next} />
      <CodeField autoFocus hint="It changes every 30 seconds. A spare phone app works too." />
      <FormAlert message={state?.formError} />
      <SubmitButton pendingLabel="Checking…">Continue</SubmitButton>
    </form>
  );
}

/** A phone app somebody else added with the password: it goes once the person's own email says so. */
export function NotMyPhone({
  next,
  email,
  confirmed,
}: {
  next: string;
  email: string;
  confirmed: boolean;
}) {
  const [state, action] = useActionState(notMyPhoneAction, null);
  return (
    <details>
      <summary className="flex min-h-11 w-fit cursor-pointer items-center font-medium text-foreground underline underline-offset-4">
        This isn&apos;t my phone
      </summary>
      <div className="flex flex-col gap-3 pt-1 text-foreground">
        <p className="m-0">
          If you never set up a code app, somebody who knows your password did. Remove it, then
          change your password.
        </p>
        <ConfirmEmailFirst needed={!confirmed} email={email}>
          <form action={action} onReset={keepForm(state)} className="flex flex-col gap-3">
            <input type="hidden" name="next" value={next} />
            <FormAlert message={state?.formError} />
            <SubmitButton pendingLabel="Removing…" className="w-auto self-start px-5">
              Remove that phone app
            </SubmitButton>
          </form>
        </ConfirmEmailFirst>
      </div>
    </details>
  );
}

export function UseAnotherLogin() {
  return (
    <form action={signOut}>
      <button
        type="submit"
        className="-my-2 min-h-11 cursor-pointer border-0 bg-transparent p-0 text-sm text-fg-muted underline"
      >
        Sign in as someone else
      </button>
    </form>
  );
}
