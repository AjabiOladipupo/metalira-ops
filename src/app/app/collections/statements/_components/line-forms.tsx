"use client";

import { useActionState, useId } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import {
  ignoreStatementLineAction,
  resolveDuplicateAction,
} from "@/server/business/collections/statement-actions";
import { keepForm } from "@/lib/keep-form";

function ReasonField({ error, label }: { error?: string; label: string }) {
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
        aria-invalid={error ? true : undefined}
        className="w-full min-w-0 rounded-lg border border-line bg-background px-3 py-2 text-[15px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal"
      />
      {error ? <p className="m-0 text-xs font-medium">{error}</p> : null}
    </div>
  );
}

/** A suspected duplicate: keep it as its own line, or ignore it, with a reason. */
export function ResolveDuplicateForm({ lineId }: { lineId: string }) {
  const [state, action] = useActionState<CompanyFormState, FormData>(resolveDuplicateAction, null);
  if (state?.ok) {
    return (
      <p role="status" className="m-0 text-sm font-medium">
        {state.message}
      </p>
    );
  }
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Decide this line"
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="lineId" value={lineId} />
      <ReasonField label="Why" error={state?.fieldErrors?.reason} />
      {state?.formError && !state.fieldErrors?.reason ? (
        <FormAlert message={state.formError} />
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          name="decision"
          value="keep"
          className="h-11 cursor-pointer rounded-lg border border-action bg-action px-4 text-sm font-semibold text-on-action hover:opacity-85"
        >
          Keep as its own line
        </button>
        <button
          type="submit"
          name="decision"
          value="ignore"
          className="h-11 cursor-pointer rounded-lg border border-line bg-background px-4 text-sm font-medium hover:bg-surface"
        >
          Ignore as a duplicate
        </button>
      </div>
    </form>
  );
}

/** Ignore a line that isn't a client payment or a payout. */
export function IgnoreLineForm({
  lineId,
  billing = true,
}: {
  lineId: string;
  /** False when the company has Clients and billing off (slice 12.0). */
  billing?: boolean;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(
    ignoreStatementLineAction,
    null,
  );
  if (state?.ok) {
    return (
      <p role="status" className="m-0 text-sm font-medium">
        {state.message}
      </p>
    );
  }
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Ignore this line"
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="lineId" value={lineId} />
      <ReasonField
        label={
          billing ? "Why it isn't a client payment or payout" : "Why it isn't a salary payment"
        }
        error={state?.fieldErrors?.reason}
      />
      {state?.formError && !state.fieldErrors?.reason ? (
        <FormAlert message={state.formError} />
      ) : null}
      <SubmitButton pendingLabel="Ignoring…" className="self-start">
        Ignore this line
      </SubmitButton>
    </form>
  );
}
