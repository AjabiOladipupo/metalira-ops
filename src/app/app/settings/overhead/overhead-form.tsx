"use client";

import { useActionState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { OVERHEAD_BASES, OVERHEAD_BASIS_LABELS } from "@/lib/revenue/overhead";
import { setOverheadRuleAction } from "@/server/revenue/overhead-actions";
import { keepForm, useFormKey } from "@/lib/keep-form";

/**
 * Settings > Overhead (slice 7.3): a new version of the company's rule, or of one overhead
 * category's rule, from a month (this month at the earliest). A started version is never edited.
 */
export function OverheadRuleForm({
  categories,
  thisMonth,
}: {
  categories: readonly { value: string; label: string }[];
  /** YYYY-MM. */
  thisMonth: string;
}) {
  const [state, action] = useActionState(setOverheadRuleAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const typed = state && !state.ok ? state.values : undefined;
  const formKey = useFormKey(state, JSON.stringify(typed ?? null));
  return (
    <form
      key={formKey}
      action={action}
      onReset={keepForm(state)}
      noValidate
      aria-label="Overhead rule"
      className="flex flex-col gap-4"
    >
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-4">
        <SelectField
          label="Applies to"
          name="categoryId"
          options={[{ value: "", label: "All overhead (company default)" }, ...categories]}
          defaultValue={typed?.categoryId ?? ""}
          error={errors?.categoryId}
        />
        <SelectField
          label="Share by"
          name="basis"
          options={OVERHEAD_BASES.map((b) => ({ value: b, label: OVERHEAD_BASIS_LABELS[b] }))}
          defaultValue={typed?.basis ?? "approved_hours"}
          error={errors?.basis}
        />
        <Field
          label="From month"
          name="fromMonth"
          type="month"
          min={thisMonth}
          required
          hint="This month at the earliest."
          defaultValue={typed?.fromMonth ?? thisMonth}
          error={errors?.fromMonth}
        />
      </div>
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Saving…" className="w-auto px-5">
          Save rule
        </SubmitButton>
        <p role="status" className="m-0 text-sm text-fg-muted">
          {state?.ok ? state.message : null}
        </p>
      </div>
    </form>
  );
}
