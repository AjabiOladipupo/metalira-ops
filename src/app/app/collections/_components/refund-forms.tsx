"use client";

import { Field, SelectField } from "@/components/form";
import {
  matchRefundAction,
  recordRefundAction,
} from "@/server/business/collections/credit-note-actions";

import { TwoStepForm } from "../../invoices/_components/invoice-forms";

/**
 * Refunds of client credit (slice 6.7, open question 21's default): Finance records the
 * company's own transfer back to the client (amount, the day paid, the bank's reference), then
 * matches it to the statement debit. Two presses each: preview, then save.
 */

const GRID = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] items-start gap-4";

export function RecordRefundForm({ clientId, today }: { clientId: string; today: string }) {
  return (
    <TwoStepForm
      action={recordRefundAction}
      hidden={{ clientId }}
      label="Refund credit"
      previewLabel="Preview"
      confirmLabel="Record the refund"
      pendingLabel="Working it out…"
    >
      {(state) => {
        const errors = state && !state.ok ? state.fieldErrors : undefined;
        const v = (n: string) => state?.values?.[n] ?? "";
        return (
          <div className={GRID}>
            <Field
              label="Amount (₦)"
              name="amount"
              inputMode="decimal"
              required
              defaultValue={v("amount")}
              error={errors?.amount}
            />
            <Field
              label="Day you paid it"
              name="paidOn"
              type="date"
              max={today}
              required
              defaultValue={v("paidOn") || today}
              error={errors?.paidOn}
            />
            <Field
              label="Bank reference"
              name="reference"
              required
              defaultValue={v("reference")}
              error={errors?.reference}
            />
            <Field
              label="Note (optional)"
              name="reason"
              defaultValue={v("reason")}
              error={errors?.reason}
            />
          </div>
        );
      }}
    </TwoStepForm>
  );
}

export function MatchRefundForm({
  clientId,
  refundId,
  debits,
}: {
  clientId: string;
  refundId: string;
  debits: { value: string; label: string }[];
}) {
  return (
    <TwoStepForm
      action={matchRefundAction}
      hidden={{ clientId, refundId }}
      label="Match to the statement"
      previewLabel="Preview"
      confirmLabel="Match it"
      pendingLabel="Working it out…"
    >
      {(state) => (
        <SelectField
          label="Statement debit"
          name="lineId"
          required
          placeholder="Choose the debit"
          options={debits}
          defaultValue={state?.values?.lineId}
          error={state && !state.ok ? state.fieldErrors?.lineId : undefined}
        />
      )}
    </TwoStepForm>
  );
}
