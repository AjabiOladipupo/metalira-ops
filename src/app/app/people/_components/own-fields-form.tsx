"use client";

import { useActionState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { keepForm } from "@/lib/keep-form";
import type { OwnField } from "@/lib/own-fields";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { fillOwnFieldsAction } from "@/server/people/own-fields-actions";

function choicesOf(field: OwnField): string[] {
  return field.kind === "yes_no" ? ["Yes", "No"] : field.choices;
}

/** One person's own-field answers (slice 2.5). An emptied box clears the answer. */
export function OwnFieldsForm({
  workerId,
  fields,
  answers,
}: {
  workerId: string;
  fields: readonly OwnField[];
  answers: Readonly<Record<string, string>>;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(fillOwnFieldsAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Your own fields"
      className="flex flex-col gap-4"
    >
      <input type="hidden" name="workerId" value={workerId} />
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,240px),1fr))] items-start gap-4">
        {fields.map((f) => {
          const was = answers[f.id] ?? "";
          const label = f.visibility === "hr" ? `${f.name} (HR only)` : f.name;
          return (
            <div key={f.id}>
              <input type="hidden" name={`was_${f.id}`} value={was} />
              {f.kind === "choice" || f.kind === "yes_no" ? (
                <SelectField
                  label={label}
                  name={`f_${f.id}`}
                  defaultValue={was}
                  placeholder="Not set"
                  options={choicesOf(f).map((c) => ({ value: c, label: c }))}
                />
              ) : (
                <Field
                  label={label}
                  name={`f_${f.id}`}
                  defaultValue={was}
                  type={f.kind === "date" ? "date" : "text"}
                  inputMode={f.kind === "number" ? "decimal" : undefined}
                  maxLength={f.kind === "text" ? 200 : undefined}
                  autoComplete="off"
                />
              )}
            </div>
          );
        })}
      </div>
      <p className="m-0 text-xs text-fg-muted">
        No NIN, BVN, bank account or pension numbers here: they have their own protected place.
      </p>
      {state && !state.ok ? (
        <FormAlert
          message={state.formError ?? Object.values(state.fieldErrors ?? {}).find(Boolean)}
        />
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Saving…" className="w-auto px-5">
          Save details
        </SubmitButton>
        {state?.ok ? (
          <span role="status" className="text-sm font-medium">
            {state.message}
          </span>
        ) : null}
      </div>
    </form>
  );
}
