"use client";

import { useActionState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { CodeAgainField } from "@/app/_two-step/code-again-field";
import { CLOSURE_REASONS, CLOSURE_REASON_LABELS } from "@/lib/closure-reasons";
import { RETENTION_MONTHS } from "@/lib/data-export";
import { keepForm } from "@/lib/keep-form";
import { closeCompanyAction, reopenCompanyAction } from "@/server/data-export/closure-actions";

/**
 * Settings > Data and export (slice 9.2): close or reopen the company's account. Owners only;
 * each asks for the password again (the database checks a password sign-in from the last 5
 * minutes). Closing also asks for CLOSE typed out.
 */
export function CloseAccountForm({ deletionDue }: { deletionDue: string }) {
  const [state, action] = useActionState(closeCompanyAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      noValidate
      aria-label="Close the account"
      className="flex flex-col gap-4"
    >
      <div
        role="note"
        data-testid="close-account-warning"
        className="flex flex-col gap-2 rounded-xl border border-foreground bg-surface p-3 text-sm sm:p-4"
      >
        <p className="m-0 font-medium">
          If you close it today, the company&apos;s data is deleted on {deletionDue},{" "}
          {RETENTION_MONTHS} months from today.
        </p>
        <p className="m-0">
          That means every person, shift, timesheet, payslip, invoice, payment and file. Download
          the full export first. Your company may have to keep payroll, tax and invoice records for
          longer than {RETENTION_MONTHS} months: check with your accountant or lawyer.
        </p>
        <p className="m-0">
          Until then the app keeps working and any owner can reopen the account. Every owner is
          emailed now, 14 days before and the day before.
        </p>
      </div>
      <SelectField
        label="Why are you closing the account?"
        name="reason"
        required
        placeholder="Choose a reason"
        options={CLOSURE_REASONS.map((value) => ({ value, label: CLOSURE_REASON_LABELS[value] }))}
        hint="Helps us improve. Only the reason is kept, no other details."
        error={errors?.reason}
        className="max-w-md"
      />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-4">
        <Field
          label="Type CLOSE to confirm"
          name="confirm"
          autoComplete="off"
          required
          error={errors?.confirm}
        />
        <Field
          label="Your password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          error={errors?.password}
        />
        <CodeAgainField error={errors?.code} />
      </div>
      <FormAlert
        message={
          state &&
          !state.ok &&
          !errors?.password &&
          !errors?.code &&
          !errors?.confirm &&
          !errors?.reason
            ? state.formError
            : undefined
        }
      />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Closing…" className="w-auto px-5">
          Close the account
        </SubmitButton>
        <p role="status" className="m-0 text-sm text-fg-muted">
          {state?.ok ? state.message : null}
        </p>
      </div>
    </form>
  );
}

export function ReopenAccountForm() {
  const [state, action] = useActionState(reopenCompanyAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      noValidate
      aria-label="Reopen the account"
      className="flex flex-col gap-4"
    >
      <Field
        label="Your password"
        name="password"
        type="password"
        autoComplete="current-password"
        required
        error={errors?.password}
        className="max-w-sm"
      />
      <CodeAgainField error={errors?.code} className="max-w-sm" />
      <FormAlert
        message={
          state && !state.ok && !errors?.password && !errors?.code ? state.formError : undefined
        }
      />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Reopening…" className="w-auto px-5">
          Reopen the account
        </SubmitButton>
        <p role="status" className="m-0 text-sm text-fg-muted">
          {state?.ok ? state.message : null}
        </p>
      </div>
    </form>
  );
}
