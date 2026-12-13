"use client";

import { useActionState } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import { joinCreateLoginAction, joinSignInAction } from "@/server/admin/actions";

export function JoinSignInForm({ token }: { token: string }) {
  const [state, action] = useActionState(joinSignInAction, null);
  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      <input type="hidden" name="token" value={token} />
      <p className="m-0 text-sm">This address already has a login. Sign in with its password.</p>
      <Field
        label="Password"
        name="password"
        type="password"
        autoComplete="current-password"
        required
        error={state?.fieldErrors?.password}
      />
      <FormAlert message={state?.formError} />
      <SubmitButton pendingLabel="Signing in…">Continue</SubmitButton>
    </form>
  );
}

export function JoinCreateLoginForm({ token }: { token: string }) {
  const [state, action] = useActionState(joinCreateLoginAction, null);
  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      <input type="hidden" name="token" value={token} />
      <Field
        label="Full name"
        name="fullName"
        autoComplete="name"
        required
        defaultValue={state?.values?.fullName}
        error={state?.fieldErrors?.fullName}
      />
      <Field
        label="Choose a password"
        name="password"
        type="password"
        autoComplete="new-password"
        required
        hint="At least 8 characters, with a letter and a number."
        error={state?.fieldErrors?.password}
      />
      <FormAlert message={state?.formError} />
      <SubmitButton pendingLabel="Setting up…">Continue</SubmitButton>
    </form>
  );
}
