"use client";

import { useActionState } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import { keepForm } from "@/lib/keep-form";
import {
  addPayGradeAction,
  addPayGradeStepAction,
  decidePayGradeChangeAction,
  proposePayGradeChangeAction,
  setPayGradesAction,
  type PayGradeActionState,
} from "@/server/payroll/pay-grade-actions";

import { PayAmountFields } from "../../people/_components/pay-amount-fields";

function Said({ state }: { state: PayGradeActionState }) {
  return state?.ok ? (
    <p role="status" className="m-0 text-sm font-medium">
      {state.message}
    </p>
  ) : (
    <FormAlert message={state?.message} />
  );
}

export function PayGradesSwitch({ enabled }: { enabled: boolean }) {
  const [state, action] = useActionState(setPayGradesAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col items-start gap-2">
      <input type="hidden" name="enabled" value={enabled ? "false" : "true"} />
      <SubmitButton
        pendingLabel="Saving…"
        className="w-auto px-5"
        variant={enabled ? "outline" : undefined}
      >
        {enabled ? "Switch pay grades off" : "Switch pay grades on"}
      </SubmitButton>
      <Said state={state} />
    </form>
  );
}

export function AddGradeForm() {
  const [state, action] = useActionState(addPayGradeAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-3">
      <Field label="New grade name" name="name" required maxLength={40} autoComplete="off" />
      <SubmitButton pendingLabel="Saving…" className="w-auto self-start px-5">
        Add grade
      </SubmitButton>
      <Said state={state} />
    </form>
  );
}

/** A new step (`step` unset), or new amounts proposed for one. */
export function StepForm({
  gradeId,
  step,
  defaults = {},
  defaultFrom,
  allowances,
}: {
  gradeId: string;
  step?: number;
  defaults?: Partial<Record<string, string>>;
  defaultFrom: string;
  allowances: readonly { id: string; name: string }[];
}) {
  const proposing = step !== undefined;
  const [state, action] = useActionState(
    proposing ? proposePayGradeChangeAction : addPayGradeStepAction,
    null,
  );
  return (
    <form action={action} onReset={keepForm(state)} noValidate className="flex flex-col gap-3 py-2">
      <input type="hidden" name="gradeId" value={gradeId} />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] gap-4">
        {proposing ? (
          <input type="hidden" name="step" value={step} />
        ) : (
          <Field label="Step number" name="step" type="number" min={1} max={50} required />
        )}
        <Field
          label="Applies from"
          name="effectiveFrom"
          type="date"
          required
          defaultValue={defaultFrom}
        />
      </div>
      <PayAmountFields payType="monthly" defaults={defaults} allowances={allowances} />
      <SubmitButton pendingLabel="Saving…" className="w-auto self-start px-5">
        {proposing ? "Send for approval" : "Add step"}
      </SubmitButton>
      <Said state={state} />
    </form>
  );
}

function DecisionButton({
  changeId,
  workerIds,
  decision,
  label,
  outline,
}: {
  changeId: string;
  workerIds: string[];
  decision: "approved" | "rejected" | "withdrawn";
  label: string;
  outline?: boolean;
}) {
  const [state, action] = useActionState(decidePayGradeChangeAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col items-start gap-1">
      <input type="hidden" name="changeId" value={changeId} />
      <input type="hidden" name="decision" value={decision} />
      <input type="hidden" name="workerIds" value={workerIds.join(",")} />
      <SubmitButton
        pendingLabel="Saving…"
        className="w-auto px-4"
        variant={outline ? "outline" : undefined}
      >
        {label}
      </SubmitButton>
      <Said state={state} />
    </form>
  );
}

export function DecideForm({
  changeId,
  workerIds,
  own,
}: {
  changeId: string;
  /** The people whose pay the approval will change, as shown. */
  workerIds: string[];
  /** The viewer proposed it: they can only withdraw. */
  own: boolean;
}) {
  return (
    <div className="flex flex-wrap items-start gap-2">
      {own ? (
        <DecisionButton
          changeId={changeId}
          workerIds={workerIds}
          decision="withdrawn"
          label="Withdraw"
          outline
        />
      ) : (
        <>
          <DecisionButton
            changeId={changeId}
            workerIds={workerIds}
            decision="approved"
            label="Approve and change pay"
          />
          <DecisionButton
            changeId={changeId}
            workerIds={workerIds}
            decision="rejected"
            label="Reject"
            outline
          />
        </>
      )}
    </div>
  );
}
