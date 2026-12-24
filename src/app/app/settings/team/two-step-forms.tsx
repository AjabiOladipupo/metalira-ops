"use client";

import { useActionState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { CodeField } from "@/app/_two-step/code-again-field";
import { TWO_STEP_RULES, type TwoStepRule } from "@/lib/auth/two-step";
import { keepForm } from "@/lib/keep-form";
import { resetTwoStepAction, setTwoStepRuleAction } from "@/server/identity/two-step-actions";

/** Owners only: who has to use two-step sign-in (slice 2.6a). */
export function TwoStepRuleForm({ rule }: { rule: TwoStepRule }) {
  const [state, action] = useActionState(setTwoStepRuleAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Who must use two-step sign-in"
      className="flex max-w-md flex-col gap-3"
      noValidate
    >
      <SelectField
        label="Who must use it"
        name="who"
        defaultValue={rule}
        options={Object.entries(TWO_STEP_RULES).map(([value, label]) => ({ value, label }))}
        hint="People without it have 14 days. After that the app opens only once it is set up."
      />
      {rule === "nobody" ? null : (
        <CodeField hint="Only needed to ask fewer people. Every owner is emailed." />
      )}
      <FormAlert message={state?.formError} />
      {state?.ok ? (
        <p role="status" className="m-0 text-sm font-medium">
          {state.message}
        </p>
      ) : null}
      <SubmitButton pendingLabel="Saving…" className="w-auto self-start px-5">
        Save
      </SubmitButton>
    </form>
  );
}

/** A lost phone: takes two-step sign-in off for one manager. */
export function ResetTwoStepForm({ userId, name }: { userId: string; name: string }) {
  const [state, action] = useActionState(resetTwoStepAction, null);
  if (state?.ok) {
    return (
      <p role="status" className="m-0 text-sm font-medium">
        {state.message}
      </p>
    );
  }
  return (
    <details className="text-sm">
      <summary className="flex min-h-11 w-fit cursor-pointer items-center font-medium underline underline-offset-4">
        Lost their phone
      </summary>
      <form
        action={action}
        onReset={keepForm(state)}
        aria-label={`Reset two-step sign-in for ${name}`}
        className="flex max-w-md flex-col gap-3 pt-1"
      >
        <input type="hidden" name="userId" value={userId} />
        <p className="m-0">
          {`Talk to ${name} first: a call or in person, not only a message. This takes two-step sign-in off, signs them out everywhere, and lets them in with their password alone until they set it up again.`}
        </p>
        <Field label="Reason" name="reason" required maxLength={500} />
        <FormAlert message={state?.formError} />
        <SubmitButton pendingLabel="Resetting…" className="w-auto self-start px-5">
          Reset two-step sign-in
        </SubmitButton>
      </form>
    </details>
  );
}
