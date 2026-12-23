"use client";

import { useActionState, useId } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import {
  pauseRemindersAction,
  resumeRemindersAction,
} from "@/server/business/collections/reminder-actions";
import { keepForm } from "@/lib/keep-form";

/**
 * Pause and resume payment reminders (slice 6.8) for a client, or for one invoice when
 * `invoiceId` is given. Owner and Finance; the page shows these only to them.
 */
export function PauseRemindersForm({
  clientId,
  invoiceId,
  label,
}: {
  clientId: string;
  invoiceId?: string;
  label: string;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(pauseRemindersAction, null);
  const id = useId();
  if (state?.ok) {
    return (
      <p role="status" className="m-0 text-sm font-medium" data-testid="reminders-paused-notice">
        {state.message}
      </p>
    );
  }
  const error = state?.fieldErrors?.reason;
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label={label}
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="clientId" value={clientId} />
      {invoiceId ? <input type="hidden" name="invoiceId" value={invoiceId} /> : null}
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="text-[13px] font-medium">
          Why pause them
        </label>
        <input
          id={id}
          name="reason"
          required
          maxLength={500}
          placeholder="In dispute"
          defaultValue={state?.values?.reason ?? ""}
          aria-invalid={error ? true : undefined}
          className="h-11 w-full min-w-0 rounded-lg border border-line bg-background px-3 text-[15px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal"
        />
        {error ? <p className="m-0 text-xs font-medium">{error}</p> : null}
      </div>
      {state?.formError && !error ? <FormAlert message={state.formError} /> : null}
      <SubmitButton pendingLabel="Pausing…" className="self-start">
        {label}
      </SubmitButton>
    </form>
  );
}

export function ResumeRemindersForm({
  clientId,
  invoiceId,
  label,
}: {
  clientId: string;
  invoiceId?: string;
  label: string;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(resumeRemindersAction, null);
  if (state?.ok) {
    return (
      <p role="status" className="m-0 text-sm font-medium" data-testid="reminders-resumed-notice">
        {state.message}
      </p>
    );
  }
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label={label}
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="clientId" value={clientId} />
      {invoiceId ? <input type="hidden" name="invoiceId" value={invoiceId} /> : null}
      {state?.formError ? <FormAlert message={state.formError} /> : null}
      <SubmitButton pendingLabel="Resuming…" className="self-start">
        {label}
      </SubmitButton>
    </form>
  );
}
