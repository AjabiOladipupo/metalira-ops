"use client";

import { useActionState } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import { adminSignOutAction, verifyTotpAction } from "@/server/admin/actions";
import { keepForm } from "@/lib/keep-form";

export function VerifyCodeForm() {
  const [state, action] = useActionState(verifyTotpAction, null);
  return (
    <div className="flex flex-col gap-4">
      <form action={action} onReset={keepForm(state)} className="flex flex-col gap-4" noValidate>
        <Field
          label="Code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          required
          autoFocus
          error={state?.fieldErrors?.code}
        />
        <FormAlert message={state?.formError} />
        <SubmitButton pendingLabel="Checking…">Sign in</SubmitButton>
      </form>
      <form action={adminSignOutAction}>
        <button type="submit" className="text-sm text-fg-muted underline">
          Use another login
        </button>
      </form>
      <p className="m-0 text-xs text-fg-muted">
        Lost your authenticator app? Ask a Metalira owner admin. They remove you and add you again,
        and you set up a new code. If you also use this phone app to sign in to Metalira Ops as a
        manager, it stays on that login: have it reset there too, before you are added again.
      </p>
    </div>
  );
}
