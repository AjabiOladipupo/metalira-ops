"use client";

import { useActionState, useId } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import {
  confirmPayoutMatchAction,
  markPaidOutsideAction,
  reversePayoutMatchAction,
} from "@/server/business/collections/payout-match-actions";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { keepForm } from "@/lib/keep-form";

/**
 * Forms for payroll payout debits (slice 6.9): accept a suggested match, reverse a match, and
 * record a left-out payslip as paid outside the file. Each takes a reason; the server's functions
 * check the role, the amounts and that nothing is matched twice.
 */

function ReasonField({
  error,
  label,
  defaultValue,
}: {
  error?: string;
  label: string;
  defaultValue?: string;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">
        {label}
      </label>
      <textarea
        id={id}
        name="reason"
        required
        maxLength={500}
        rows={2}
        defaultValue={defaultValue}
        aria-invalid={error ? true : undefined}
        className="w-full min-w-0 rounded-lg border border-line bg-background px-3 py-2 text-[15px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal"
      />
      {error ? <p className="m-0 text-xs font-medium">{error}</p> : null}
    </div>
  );
}

function Done({ message }: { message?: string }) {
  return (
    <p role="status" className="m-0 text-sm font-medium">
      {message}
    </p>
  );
}

/** "This debit paid that file (or worker)". */
export function ConfirmPayoutMatchForm({
  lineId,
  basis,
  targetId,
  runId,
  label,
}: {
  lineId: string;
  basis: string;
  targetId: string;
  runId: string;
  label: string;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(
    confirmPayoutMatchAction,
    null,
  );
  if (state?.ok) return <Done message={state.message} />;
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label={`Match to ${label}`}
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="lineId" value={lineId} />
      <input type="hidden" name="basis" value={basis} />
      <input type="hidden" name="targetId" value={targetId} />
      <input type="hidden" name="runId" value={runId} />
      <ReasonField
        label="Why this is the one"
        defaultValue="Checked against the bank's payment record"
        error={state?.fieldErrors?.reason}
      />
      {state?.formError && !state.fieldErrors?.reason ? (
        <FormAlert message={state.formError} />
      ) : null}
      <SubmitButton pendingLabel="Matching…" className="self-start">
        Accept match
      </SubmitButton>
    </form>
  );
}

export function ReversePayoutMatchForm({ groupId, runId }: { groupId: string; runId: string }) {
  const [state, action] = useActionState<CompanyFormState, FormData>(
    reversePayoutMatchAction,
    null,
  );
  if (state?.ok) return <Done message={state.message} />;
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Reverse this match"
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="groupId" value={groupId} />
      <input type="hidden" name="runId" value={runId} />
      <ReasonField label="Why it is reversed" error={state?.fieldErrors?.reason} />
      {state?.formError && !state.fieldErrors?.reason ? (
        <FormAlert message={state.formError} />
      ) : null}
      <SubmitButton pendingLabel="Reversing…" className="self-start">
        Reverse the match
      </SubmitButton>
    </form>
  );
}

/**
 * A left-out payslip the company paid by its own transfer: with the statement debit (from the
 * Money out screen) or the day it was paid (from the Pay step).
 */
export function MarkPaidOutsideForm({
  itemId,
  runId,
  lineId,
  today,
  minDate,
}: {
  itemId: string;
  runId: string;
  lineId?: string;
  today: string;
  minDate: string;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(markPaidOutsideAction, null);
  const dateId = useId();
  if (state?.ok) return <Done message={state.message} />;
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Record as paid outside the file"
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="itemId" value={itemId} />
      <input type="hidden" name="runId" value={runId} />
      {lineId ? (
        <input type="hidden" name="lineId" value={lineId} />
      ) : (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={dateId} className="text-[13px] font-medium">
            Paid on
          </label>
          <input
            id={dateId}
            type="date"
            name="paidOn"
            required
            max={today}
            min={minDate}
            defaultValue={state?.values?.paidOn ?? today}
            aria-invalid={state?.fieldErrors?.paidOn ? true : undefined}
            className="h-11 w-full max-w-56 rounded-lg border border-line bg-background px-3 text-[15px]"
          />
          {state?.fieldErrors?.paidOn ? (
            <p className="m-0 text-xs font-medium">{state.fieldErrors.paidOn}</p>
          ) : null}
        </div>
      )}
      <ReasonField label="How it was paid" error={state?.fieldErrors?.reason} />
      {state?.formError && !state.fieldErrors?.reason ? (
        <FormAlert message={state.formError} />
      ) : null}
      <SubmitButton pendingLabel="Recording…" className="self-start">
        Record as paid outside the file
      </SubmitButton>
    </form>
  );
}
