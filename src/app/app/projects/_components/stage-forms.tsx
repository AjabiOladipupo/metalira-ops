"use client";

import { useSay } from "@/components/words";
import { useActionState, useState } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { addStageAction, markStageDoneAction } from "@/server/projects/simple-actions";
import { keepForm } from "@/lib/keep-form";

/**
 * Stages and billing on a Simple project (slice PJ.S, docs/PHASE_8.md "What PJ.S built"): add a
 * stage with its amount, and "Mark done and bill" (one person; the amount goes to Ready to bill once,
 * and the invoice is still drafted and posted as usual). The database checks everything again.
 */

/** "Add stage": a name and, when the project bills, the amount before VAT. */
export function AddStageForm({ projectId, bills }: { projectId: string; bills: boolean }) {
  const say = useSay();
  const [state, formAction] = useActionState<CompanyFormState, FormData>(addStageAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const values = state && !state.ok ? state.values : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Add a stage"
      className="flex flex-col gap-3"
      data-testid="stage-add-form"
    >
      <input type="hidden" name="projectId" value={projectId} />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] items-start gap-3">
        <Field
          label="Stage"
          name="name"
          required
          maxLength={120}
          placeholder={say("{Site} survey")}
          defaultValue={values?.name ?? ""}
          error={errors?.name}
        />
        {bills ? (
          <Field
            label="Amount before VAT (₦)"
            name="amount"
            inputMode="decimal"
            placeholder="250,000"
            defaultValue={values?.amount ?? ""}
            error={errors?.amount}
          />
        ) : null}
      </div>
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      <SubmitButton pendingLabel="Adding…" className="sm:w-auto sm:self-start sm:px-5">
        Add stage
      </SubmitButton>
      {state?.ok ? (
        <p role="status" className="m-0 text-sm font-medium" data-testid="stage-saved">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}

/**
 * "Mark done and bill": a second press confirms, naming what it bills. One person; the stage's
 * amount goes to Ready to bill once.
 */
export function MarkStageDoneButton({
  projectId,
  phaseId,
  stage,
  amount,
  bills = false,
}: {
  projectId: string;
  phaseId: string;
  stage: string;
  /** "₦250,000" when the stage bills; null when it has no amount. */
  amount: string | null;
  /** The project bills its stages (money review M1: a stage with no amount is warned about). */
  bills?: boolean;
}) {
  const [state, formAction, pending] = useActionState<CompanyFormState, FormData>(
    markStageDoneAction,
    null,
  );
  const [asking, setAsking] = useState(false);
  const unbilled = bills && !amount;
  const label = amount
    ? "Mark done and bill"
    : unbilled
      ? "Mark done without billing"
      : "Mark done";
  if (state?.ok) {
    return (
      <p role="status" className="m-0 text-sm font-medium" data-testid="stage-done-saved">
        {state.message}
      </p>
    );
  }
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      className="flex flex-col items-start gap-2"
      data-testid="stage-done-form"
    >
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="phaseId" value={phaseId} />
      {asking ? (
        <>
          <p className="m-0 text-sm" data-testid="stage-done-confirm">
            {amount
              ? `${stage} is done and ${amount} goes to Ready to bill for the next invoice.`
              : unbilled
                ? "This stage has no amount. Marking it done means it can't be billed later."
                : `${stage} is done.`}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={pending} className="h-11 rounded-lg px-5">
              {pending
                ? "Saving…"
                : amount
                  ? `Yes, bill ${amount}`
                  : unbilled
                    ? "Yes, mark done without billing"
                    : "Yes, mark done"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="h-11"
              onClick={() => setAsking(false)}
              disabled={pending}
            >
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <Button
          type="button"
          variant="outline"
          className="h-11 rounded-lg px-4"
          onClick={() => setAsking(true)}
          aria-label={`${label}: ${stage}`}
        >
          {label}
        </Button>
      )}
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
    </form>
  );
}
