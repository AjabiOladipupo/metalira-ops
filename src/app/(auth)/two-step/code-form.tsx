"use client";

import { useActionState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { CodeField } from "@/app/_two-step/code-again-field";
import { keepForm } from "@/lib/keep-form";
import { signOut } from "@/server/identity/actions";
import { signInCodeAction } from "@/server/identity/two-step-actions";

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
