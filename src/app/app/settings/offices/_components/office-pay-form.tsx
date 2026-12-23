"use client";

import { useActionState, useState } from "react";

import { FormAlert, SelectField, SubmitButton } from "@/components/form";
import { PayRuleEffect } from "@/components/pay-rule-effect";
import { OFFICE_FOLLOWS_LABEL, type OfficeFollows } from "@/lib/payroll/office-pay";
import {
  setOfficePayRuleAction,
  type OfficePayFormState,
} from "@/server/payroll/office-pay-actions";
import { keepForm, useFormKey } from "@/lib/keep-form";

/** Usual days or the rota, from a pay cycle (slice 12.7): check first, then save. */
export function OfficePayForm({
  siteId,
  initial,
  cycles,
}: {
  siteId: string;
  initial: OfficeFollows;
  cycles: { value: string; label: string }[];
}) {
  const [state, action] = useActionState<OfficePayFormState, FormData>(
    setOfficePayRuleAction,
    null,
  );
  const [editedAfter, setEditedAfter] = useState<OfficePayFormState>(null);
  const preview = state?.ok && editedAfter !== state ? state.preview : undefined;
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const formKey = useFormKey(state, JSON.stringify(state?.values ?? null));
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="How do working days count here?"
      className="flex flex-col gap-4"
      onChange={() => setEditedAfter(state)}
    >
      <input type="hidden" name="siteId" value={siteId} />
      <input type="hidden" name="intent" value={preview ? "save" : "preview"} />
      <div
        key={formKey}
        className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] items-start gap-4"
      >
        <SelectField
          label="How do working days count here?"
          name="follows"
          options={(["usual", "rota"] as const).map((value) => ({
            value,
            label: OFFICE_FOLLOWS_LABEL[value],
          }))}
          defaultValue={state?.values?.follows ?? (initial === "rota" ? "usual" : "rota")}
          error={errors?.follows}
        />
        <SelectField
          label="From the pay cycle"
          name="effectiveFrom"
          options={cycles}
          defaultValue={state?.values?.effectiveFrom ?? cycles[1]?.value ?? cycles[0]?.value}
          error={errors?.effectiveFrom}
        />
      </div>
      {preview ? (
        <div
          data-testid="office-pay-preview"
          className="flex flex-col gap-3 rounded-xl border border-foreground bg-surface p-4"
        >
          <p className="m-0 text-sm font-semibold">{preview.summary}</p>
          <dl className="m-0 grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-1.5 text-sm">
            {preview.changes.map((c) => (
              <div key={c.label} className="contents">
                <dt className="text-fg-muted">{c.label}</dt>
                <dd className="m-0 text-right break-words tabular-nums">
                  {c.before !== undefined ? (
                    <span className="text-fg-muted">{c.before} → </span>
                  ) : null}
                  {c.after}
                </dd>
              </div>
            ))}
          </dl>
          {preview.mustTick ? (
            // Ticking it confirms the preview on screen, so it never goes back to checking.
            <label
              className="flex items-start gap-2.5 text-sm"
              onChange={(e) => e.stopPropagation()}
            >
              <input
                type="checkbox"
                name={preview.mustTick.name}
                required
                className="mt-0.5 size-[18px] shrink-0 accent-foreground"
              />
              <span>{preview.mustTick.label}</span>
            </label>
          ) : null}
        </div>
      ) : null}
      {preview && state?.moneyEffect ? <PayRuleEffect view={state.moneyEffect} /> : null}
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      {state?.ok && state.message ? (
        <p role="status" className="m-0 text-sm font-medium">
          {state.message}
        </p>
      ) : null}
      <SubmitButton pendingLabel="Working…" className="sm:w-auto sm:self-start sm:px-5">
        {preview ? "Confirm and save" : "Check"}
      </SubmitButton>
    </form>
  );
}
