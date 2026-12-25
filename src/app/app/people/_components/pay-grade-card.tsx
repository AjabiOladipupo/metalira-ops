"use client";

import { useActionState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { keepForm } from "@/lib/keep-form";
import { assignPayGradeAction } from "@/server/payroll/pay-grade-actions";

/** Slice 3.7: puts a person on a grade and step, which writes their new dated pay rate. */
export function PayGradeForm({
  workerId,
  options,
  defaultFrom,
  minFrom,
}: {
  workerId: string;
  options: { value: string; label: string }[];
  defaultFrom: string;
  minFrom: string;
}) {
  const [state, action] = useActionState(assignPayGradeAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Put on a pay grade"
      className="flex flex-col gap-4 rounded-xl border border-line p-4 sm:p-5"
    >
      <input type="hidden" name="workerId" value={workerId} />
      <div className="flex flex-col gap-1">
        <h3 className="m-0 text-base font-semibold">Put on a pay grade</h3>
        <p className="m-0 text-sm text-fg-muted">
          Saves a new monthly pay rate from the step&apos;s amounts. Other named allowances they
          have that are still in use stay.
        </p>
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] gap-4">
        <SelectField label="Grade and step" name="gradeStep" options={options} />
        <Field
          label="Pay from"
          name="effectiveFrom"
          type="date"
          min={minFrom}
          required
          defaultValue={defaultFrom}
        />
      </div>
      <SubmitButton pendingLabel="Saving…" className="w-auto self-start px-5">
        Save pay from the table
      </SubmitButton>
      {state?.ok ? (
        <p role="status" className="m-0 text-sm font-medium">
          {state.message}
        </p>
      ) : (
        <FormAlert message={state?.message} />
      )}
    </form>
  );
}
