"use client";

import { useActionState } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import { formatDate } from "@/lib/dates";
import { keepForm, useFormKey } from "@/lib/keep-form";
import { OFFBOARDING_PRESET, daysText, noticeEndsOn } from "@/lib/offboarding/presets";
import { confirmProbationAction, endProbationAction } from "@/server/people/probation-actions";

/**
 * Slice L2.18: the person's two decisions on an employee's probation. Confirm records the
 * decision with an optional note; End employment ends it on the last working day (closing their
 * assignments, as the usual End employment does) with a reason, and records the decision. Each
 * is recorded once and never edited.
 */
export function ConfirmProbationForm({ workerId }: { workerId: string }) {
  const [state, action] = useActionState(confirmProbationAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const typed = state && !state.ok ? state.values : undefined;
  const formKey = useFormKey(state, JSON.stringify(typed ?? null));
  return (
    <form
      key={formKey}
      action={action}
      onReset={keepForm(state)}
      noValidate
      aria-label="Confirm after probation"
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="workerId" value={workerId} />
      <Field
        label="Note"
        name="note"
        hint="Optional. Kept with the decision. No phone or ID numbers."
        maxLength={500}
        defaultValue={typed?.note ?? ""}
        error={errors?.note}
      />
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Saving…" className="w-auto px-5">
          Confirm
        </SubmitButton>
        <p role="status" className="m-0 text-sm text-fg-muted">
          {state?.ok ? state.message : null}
        </p>
      </div>
    </form>
  );
}

export function EndProbationForm({
  workerId,
  today,
  noticeDays,
}: {
  workerId: string;
  today: string;
  /**
   * Slice L2.14: offboarding preset A's notice during probation. The last day defaults to its
   * end; an earlier one pays the notice in lieu on the final pay.
   */
  noticeDays: number;
}) {
  const [state, action] = useActionState(endProbationAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const typed = state && !state.ok ? state.values : undefined;
  const ends = noticeEndsOn(today, noticeDays);
  const formKey = useFormKey(state, JSON.stringify(typed ?? null));
  return (
    <form
      key={formKey}
      action={action}
      onReset={keepForm(state)}
      noValidate
      aria-label="End employment during probation"
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="workerId" value={workerId} />
      <p className="m-0 text-sm">
        Notice during probation: {daysText(noticeDays)} (preset {OFFBOARDING_PRESET.letter},{" "}
        {OFFBOARDING_PRESET.label}). Given today, it runs to {formatDate(ends)}; a last day before
        that pays the notice in lieu. Confirm with an adviser.
      </p>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-4">
        <Field
          label="Last working day"
          name="endDate"
          type="date"
          required
          defaultValue={typed?.endDate ?? ends}
          error={errors?.endDate}
        />
        <Field
          label="Reason"
          name="reason"
          required
          hint="Kept with the decision. No phone or ID numbers."
          maxLength={500}
          defaultValue={typed?.reason ?? ""}
          error={errors?.reason}
        />
      </div>
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Saving…" className="w-auto px-5">
          End employment
        </SubmitButton>
        <p role="status" className="m-0 text-sm text-fg-muted">
          {state?.ok ? state.message : null}
        </p>
      </div>
    </form>
  );
}
