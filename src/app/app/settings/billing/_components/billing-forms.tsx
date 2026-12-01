"use client";

import { useActionState, useState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  addVatVersionAction,
  confirmAccountantAction,
  setRemindersAction,
  type VatVersionFormState,
} from "@/server/business/invoicing/billing-settings-actions";
import type { CompanyFormState } from "@/server/identity/company-form-state";

const GRID = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] items-start gap-4";

function typed(state: CompanyFormState, name: string, fallback: string): string {
  return state?.values?.[name] ?? fallback;
}

/**
 * "Add a version" of the VAT rate: a rate, a start date (tomorrow or later) and a reason. The
 * first press previews what changes (the SQL dry run); "Save version" then adds it. Editing
 * anything after the preview hides "Save version" until it is previewed again.
 */
export function AddVatVersionForm({
  minDate,
  currentRate,
  accountantLine,
}: {
  minDate: string;
  currentRate: string;
  accountantLine: string;
}) {
  const [state, action] = useActionState<VatVersionFormState, FormData>(addVatVersionAction, null);
  const [editedAfter, setEditedAfter] = useState<VatVersionFormState>(null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const preview = state?.ok ? state.preview : undefined;
  const showSave = preview !== undefined && !preview.unchanged && editedAfter !== state;

  return (
    <form
      action={action}
      aria-label="Add a version of the VAT rate"
      className="flex flex-col gap-4"
      onChange={() => setEditedAfter(state)}
    >
      <div className={GRID}>
        <Field
          label="VAT rate (%)"
          name="rate"
          inputMode="decimal"
          required
          defaultValue={typed(state, "rate", currentRate)}
          error={errors?.rate}
        />
        <Field
          label="Starts"
          name="effectiveFrom"
          type="date"
          required
          min={minDate}
          defaultValue={typed(state, "effectiveFrom", minDate)}
          hint="Tomorrow or later. An invoice uses the rate in force on its issue date."
          error={errors?.effectiveFrom}
        />
      </div>
      <Field
        label="Reason"
        name="reason"
        required
        maxLength={500}
        placeholder="Accountant's advice of 3 Dec 2026"
        defaultValue={typed(state, "reason", "")}
        error={errors?.reason}
      />
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      {state?.ok && state.message ? (
        <p role="status" className="m-0 text-sm">
          {state.message}
        </p>
      ) : null}
      {preview ? (
        <section
          aria-label="What changes"
          className="flex flex-col gap-2 rounded-xl border border-line p-4"
        >
          <p className="m-0 text-[15px] font-medium" data-testid="vat-preview">
            {preview.summary}
          </p>
          {editedAfter === state ? (
            <p className="m-0 text-sm text-fg-muted">
              You changed something. Preview again before saving.
            </p>
          ) : null}
        </section>
      ) : null}
      <p className="m-0 rounded-lg bg-surface px-3 py-2.5 text-[13px] font-medium">
        {accountantLine}
      </p>
      <div className="flex flex-col gap-3 sm:flex-row">
        <Button
          type="submit"
          name="intent"
          value="preview"
          variant={showSave ? "outline" : "default"}
          className="h-11 sm:px-5"
        >
          {preview ? "Preview again" : "Preview change"}
        </Button>
        {showSave ? (
          <Button type="submit" name="intent" value="save" className="h-11 sm:px-5">
            Save version
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/** The owner records the accountant's confirmation of VAT and WHT handling, once. */
export function ConfirmAccountantForm() {
  const [state, action] = useActionState<CompanyFormState, FormData>(confirmAccountantAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form
      action={action}
      aria-label="Record your accountant's confirmation"
      className="flex flex-col gap-3"
    >
      <Field
        label="Who confirmed the VAT and WHT handling, and when"
        name="note"
        required
        maxLength={500}
        placeholder="Confirmed by our accountant on 2 Dec 2026"
        defaultValue={typed(state, "note", "")}
        error={errors?.note}
      />
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      {state?.ok ? (
        <p role="status" className="m-0 text-sm">
          {state.message}
        </p>
      ) : null}
      <SubmitButton pendingLabel="Recording…" className="sm:w-auto sm:self-start sm:px-5">
        Record your accountant&apos;s confirmation
      </SubmitButton>
    </form>
  );
}

const REMINDER_OPTIONS = [
  { value: "on", label: "On: email overdue invoices to billing contacts" },
  { value: "off", label: "Off: no automatic reminders" },
];

/** Turns invoice reminders on or off, with a reason. */
export function RemindersForm({ enabled }: { enabled: boolean }) {
  const [state, action] = useActionState<CompanyFormState, FormData>(setRemindersAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form action={action} aria-label="Invoice reminders" className="flex flex-col gap-3">
      <div className={GRID}>
        <SelectField
          label="Reminders"
          name="enabled"
          options={REMINDER_OPTIONS}
          defaultValue={typed(state, "enabled", enabled ? "on" : "off")}
          error={errors?.enabled}
        />
        <Field
          label="Reason"
          name="reason"
          required
          maxLength={500}
          placeholder="Clients prefer a phone call first"
          defaultValue={typed(state, "reason", "")}
          error={errors?.reason}
        />
      </div>
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      {state?.ok ? (
        <p role="status" className="m-0 text-sm">
          {state.message}
        </p>
      ) : null}
      <SubmitButton pendingLabel="Saving…" className="sm:w-auto sm:self-start sm:px-5">
        Save reminders
      </SubmitButton>
    </form>
  );
}
