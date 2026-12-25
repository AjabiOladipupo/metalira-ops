"use client";

import { useActionState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { keepForm } from "@/lib/keep-form";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { setLineBreakAction } from "@/server/workforce/work-rules-actions";

/** A manager's record of one day's break: the exception to what the worker recorded. */
export function BreakForm({ lineId, minutes }: { lineId: string; minutes: number }) {
  const [state, action] = useActionState<CompanyFormState, FormData>(setLineBreakAction, null);
  const error = (name: string) => (state && !state.ok ? state.fieldErrors?.[name] : undefined);
  return (
    <details className="rounded-lg border border-line px-3 py-1">
      <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
        Record the break
      </summary>
      <form
        action={action}
        onReset={keepForm(state)}
        aria-label="Record the break"
        className="flex max-w-md flex-col gap-3 pb-2"
      >
        <input type="hidden" name="lineId" value={lineId} />
        <SelectField
          label="Break taken"
          name="took"
          defaultValue="no"
          options={[
            { value: "no", label: "No, it was not taken" },
            { value: "yes", label: "Yes, it was taken" },
          ]}
        />
        <Field
          label="Minutes (if taken)"
          name="minutes"
          inputMode="numeric"
          defaultValue={minutes}
          error={error("minutes")}
        />
        <Field label="Reason" name="reason" maxLength={500} error={error("reason")} />
        <FormAlert message={state && !state.ok ? state.formError : undefined} />
        <p role="status" className="m-0 text-sm text-fg-muted">
          {state?.ok ? state.message : null}
        </p>
        <SubmitButton pendingLabel="Saving…" className="sm:w-auto sm:self-start sm:px-5">
          Save
        </SubmitButton>
      </form>
    </details>
  );
}
