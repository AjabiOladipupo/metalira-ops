"use client";

import { useActionState } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import { adminSignInAction } from "@/server/admin/actions";
import { keepForm } from "@/lib/keep-form";

export function AdminSignInForm() {
  const [state, action] = useActionState(adminSignInAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-4" noValidate>
      <Field
        label="Email"
        name="email"
        type="email"
        autoComplete="username"
        inputMode="email"
        required
        defaultValue={state?.values?.email}
        error={state?.fieldErrors?.email}
      />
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
