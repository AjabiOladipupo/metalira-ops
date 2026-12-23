"use client";

import { useActionState } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import { createCompanyWithGoogleAction } from "@/server/identity/google-actions";
import { keepForm } from "@/lib/keep-form";

/** Slice GS.1: a new owner who signed up with Google names their company. */
export function CreateCompanyForm({
  fullName,
  dpa,
}: {
  fullName: string;
  /** The customer DPA (slice 9.3), as on /set-password. */
  dpa: { approved: boolean; version: string; href: string };
}) {
  const [state, action] = useActionState(createCompanyWithGoogleAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      className="flex flex-col gap-4"
      noValidate
      aria-label="Create your company"
    >
      <Field
        label="Your full name"
        name="fullName"
        autoComplete="name"
        required
        defaultValue={state?.values?.fullName ?? fullName}
        error={state?.fieldErrors?.fullName}
      />
      <Field
        label="Company name"
        name="companyName"
        autoComplete="organization"
        required
        hint="As your staff and customers know it. You can add the registered name later."
        defaultValue={state?.values?.companyName}
        error={state?.fieldErrors?.companyName}
      />
      {dpa.approved ? (
        <div className="flex flex-col gap-1">
          <label className="flex min-h-11 items-start gap-3 text-[15px]">
            <input
              type="checkbox"
              name="dpa"
              value="yes"
              required
              aria-invalid={state?.fieldErrors?.dpa ? true : undefined}
              className="mt-1 size-5 shrink-0 accent-[var(--fg)]"
            />
            <span>
              I accept the{" "}
              <a href={dpa.href} target="_blank" rel="noopener" className="text-signal">
                Data Processing Agreement
              </a>{" "}
              (version {dpa.version}) on behalf of the company.
            </span>
          </label>
          {state?.fieldErrors?.dpa ? (
            <p className="m-0 text-xs font-medium">{state.fieldErrors.dpa}</p>
          ) : null}
        </div>
      ) : (
        <p className="m-0 text-sm text-fg-muted">
          Metalira processes your company&apos;s data under a{" "}
          <a href={dpa.href} target="_blank" rel="noopener" className="text-signal">
            Data Processing Agreement
          </a>
          . The DPA is being finalised; you&apos;ll be asked to accept it.
        </p>
      )}
      <FormAlert message={state?.formError} />
      <SubmitButton pendingLabel="Creating…">Create company</SubmitButton>
    </form>
  );
}
