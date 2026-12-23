"use client";

import { useActionState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { PROBATION_PRESETS } from "@/lib/probation";
import { setProbationPolicyAction } from "@/server/people/probation-actions";
import { keepForm, useFormKey } from "@/lib/keep-form";

/**
 * Settings > Probation (slice L2.18): the preset for people added from a date (today at the
 * earliest). Each save is a new dated version; a past version is never edited.
 */
export function ProbationPolicyForm({ current, today }: { current: string; today: string }) {
  const [state, action] = useActionState(setProbationPolicyAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const typed = state && !state.ok ? state.values : undefined;
  const formKey = useFormKey(state, JSON.stringify(typed ?? null));
  return (
    <form
      key={formKey}
      action={action}
      onReset={keepForm(state)}
      noValidate
      aria-label="Probation preset"
      className="flex flex-col gap-4"
    >
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-4">
        <SelectField
          label="Preset"
          name="preset"
          defaultValue={typed?.preset ?? (current === "none" ? "three_months" : current)}
          options={PROBATION_PRESETS.map((p) => ({
            value: p.id,
            label: p.letter ? `${p.label} (preset ${p.letter})` : p.label,
          }))}
          hint="3 months from the start date, no extension; or no probation."
          error={errors?.preset}
        />
        <Field
          label="For people added from"
          name="effectiveFrom"
          type="date"
          min={today}
          required
          defaultValue={typed?.effectiveFrom ?? today}
          error={errors?.effectiveFrom}
        />
      </div>
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Saving…" className="w-auto px-5">
          Save preset
        </SubmitButton>
        <p role="status" className="m-0 text-sm text-fg-muted">
          {state?.ok ? state.message : null}
        </p>
      </div>
    </form>
  );
}
