"use client";

import { useActionState } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import { addDays } from "@/lib/dates";
import { keepForm, useFormKey } from "@/lib/keep-form";
import { MAX_PROBATION_NOTICE_DAYS } from "@/lib/offboarding/presets";
import { setOffboardingPolicyAction } from "@/server/people/offboarding-actions";

/**
 * Settings > Leavers (slice L2.14): the notice during probation preset A pre-fills, for notice
 * given from a date (tomorrow at the earliest). Each save is a new dated version; a started
 * version is never edited.
 */
export function OffboardingPolicyForm({ current, today }: { current: number; today: string }) {
  const [state, action] = useActionState(setOffboardingPolicyAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const typed = state && !state.ok ? state.values : undefined;
  const tomorrow = addDays(today, 1);
  const formKey = useFormKey(state, JSON.stringify(typed ?? null));
  return (
    <form
      key={formKey}
      action={action}
      onReset={keepForm(state)}
      noValidate
      aria-label="Notice during probation"
      className="flex flex-col gap-4"
    >
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-4">
        <Field
          label="Notice during probation, working days"
          name="probationNoticeDays"
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_PROBATION_NOTICE_DAYS}
          required
          hint="1 day under the Labour Act, unless your contracts set more."
          defaultValue={typed?.probationNoticeDays ?? String(current)}
          error={errors?.probationNoticeDays}
        />
        <Field
          label="For notice given from"
          name="effectiveFrom"
          type="date"
          min={tomorrow}
          required
          hint="Tomorrow at the earliest."
          defaultValue={typed?.effectiveFrom ?? tomorrow}
          error={errors?.effectiveFrom}
        />
      </div>
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Saving…" className="w-auto px-5">
          Save
        </SubmitButton>
        <p role="status" className="m-0 text-sm text-fg-muted">
          {state?.ok ? state.message : null}
        </p>
      </div>
    </form>
  );
}
