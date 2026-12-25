"use client";

import { useActionState, useState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { keepForm, useFormKey } from "@/lib/keep-form";
import { MAX_SPLIT_PARTS } from "@/lib/revenue/cost-split";
import { saveCostGrantAction, setCostSplitAction } from "@/server/revenue/cost-split-actions";

/** Slice 3.11: a new dated split of one person's cost, or ending it. Pay is never changed. */
export function CostSplitForm({
  workerId,
  targets,
  thisMonth,
  hasSplit,
}: {
  workerId: string;
  targets: readonly { value: string; label: string }[];
  /** YYYY-MM. */
  thisMonth: string;
  hasSplit: boolean;
}) {
  const [state, action] = useActionState(setCostSplitAction, null);
  const typed = state && !state.ok ? state.values : undefined;
  const formKey = useFormKey(state, JSON.stringify(typed ?? null));
  const [lines, setLines] = useState(2);
  const options = [{ value: "", label: "Choose" }, ...targets];
  return (
    <form
      key={formKey}
      action={action}
      onReset={keepForm(state)}
      noValidate
      aria-label="Cost split"
      className="flex flex-col gap-4"
    >
      <input type="hidden" name="workerId" value={workerId} />
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_140px]">
          <SelectField
            label={`Line ${i + 1}: charge to`}
            name={`target${i}`}
            options={options}
            defaultValue={typed?.[`target${i}`] ?? ""}
          />
          <Field
            label="Percentage"
            name={`percent${i}`}
            inputMode="decimal"
            defaultValue={typed?.[`percent${i}`] ?? ""}
          />
        </div>
      ))}
      {lines < MAX_SPLIT_PARTS ? (
        <button
          type="button"
          className="self-start text-sm font-semibold underline"
          onClick={() => setLines(lines + 1)}
        >
          Add a line
        </button>
      ) : null}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-4">
        <Field
          label="From month"
          name="fromMonth"
          type="month"
          required
          defaultValue={typed?.fromMonth ?? thisMonth}
        />
        <Field label="Reason" name="reason" required defaultValue={typed?.reason ?? ""} />
      </div>
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Saving…" className="w-auto px-5">
          Save split
        </SubmitButton>
        {hasSplit ? (
          <button type="submit" name="end" value="true" className="text-sm font-semibold underline">
            End the split from that month
          </button>
        ) : null}
        <p role="status" className="m-0 text-sm text-fg-muted">
          {state?.ok ? state.message : null}
        </p>
      </div>
    </form>
  );
}

export function CostGrantForm() {
  const [state, action] = useActionState(saveCostGrantAction, null);
  const typed = state && !state.ok ? state.values : undefined;
  const formKey = useFormKey(state, JSON.stringify(typed ?? null));
  return (
    <form
      key={formKey}
      action={action}
      onReset={keepForm(state)}
      noValidate
      aria-label="New grant"
      className="flex flex-wrap items-end gap-3"
    >
      <Field label="New grant name" name="name" defaultValue={typed?.name ?? ""} />
      <SubmitButton pendingLabel="Adding…" className="w-auto px-5">
        Add grant
      </SubmitButton>
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      <p role="status" className="m-0 text-sm text-fg-muted">
        {state?.ok ? state.message : null}
      </p>
    </form>
  );
}
