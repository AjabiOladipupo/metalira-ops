"use client";

import { useActionState } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import { setPasswordAction } from "@/server/identity/password-actions";
import { keepForm } from "@/lib/keep-form";

/** Choose a password after an email link (slice 1.13). */
export function SetPasswordForm({
  next,
  company,
  dpa,
}: {
  next: string;
  /** For a new company's owner: their name and company name, prefilled from sign-up. */
  company: { fullName: string; companyName: string } | null;
  /**
   * The customer DPA (slice 9.3), for a new company's owner: accepted here once the lawyer has
   * approved it (LEGAL_DOCS_APPROVED); until then a line says it is being finalised.
   */
  dpa: { approved: boolean; version: string; href: string };
}) {
  const [state, action] = useActionState(setPasswordAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      className="flex flex-col gap-4"
      noValidate
      aria-label="Set your password"
    >
      <input type="hidden" name="next" value={next} />
      {company ? (
        <>
          <input type="hidden" name="withCompany" value="1" />
          <Field
            label="Your full name"
            name="fullName"
            autoComplete="name"
            required
            defaultValue={state?.values?.fullName ?? company.fullName}
            error={state?.fieldErrors?.fullName}
          />
          <Field
            label="Company name"
            name="companyName"
            autoComplete="organization"
            required
            hint="Check it: this is the company your account will own."
            defaultValue={state?.values?.companyName ?? company.companyName}
            error={state?.fieldErrors?.companyName}
          />
          {dpa.approved ? (
            <div className="flex flex-col gap-1">
              <input type="hidden" name="dpaVersion" value={dpa.version} />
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
            <p className="m-0 text-sm text-fg-muted" data-testid="signup-dpa-finalising">
              Metalira processes your company&apos;s data under a{" "}
              <a href={dpa.href} target="_blank" rel="noopener" className="text-signal">
                Data Processing Agreement
              </a>
              . The DPA is being finalised; you&apos;ll be asked to accept it.
            </p>
          )}
        </>
      ) : null}
      <Field
        label="Choose a password"
        name="password"
        type="password"
        autoComplete="new-password"
        required
        minLength={8}
        maxLength={72}
        hint="At least 8 characters, with letters and numbers. You sign in with it from now on."
        error={state?.fieldErrors?.password}
      />
      <FormAlert message={state?.formError} />
      <SubmitButton pendingLabel="Saving…">Save password</SubmitButton>
    </form>
  );
}
