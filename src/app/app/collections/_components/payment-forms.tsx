"use client";

import { useActionState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import {
  allocatePaymentAction,
  applyCreditAction,
  confirmPaymentAction,
  keepAsCreditAction,
  reverseAllocationAction,
  type PaymentFormState,
} from "@/server/business/collections/payment-actions";
import { keepForm } from "@/lib/keep-form";

import { TwoStepForm } from "../../invoices/_components/invoice-forms";

/**
 * Forms for money in (slice 6.5). Accept sends the proposal's figures in one press; Change, Keep
 * as credit, Allocate, Reverse and Apply credit show the server's preview (the invoice balances
 * before and after) and then confirm. The database checks the role and every invariant again.
 */

export interface InvoiceOption {
  value: string;
  label: string;
}

export interface PrefilledAllocation {
  invoiceId: string;
  /** Naira as the form sends it: "417780.00". */
  amount: string;
  wht: string;
  vat: string;
}

export const GRID =
  "grid grid-cols-[repeat(auto-fit,minmax(min(100%,140px),1fr))] items-start gap-3";

export const valueOf = (state: PaymentFormState, name: string, fallback = "") =>
  state?.values?.[name] ?? fallback;

/** One click: the proposal's allocations (with WHT and VAT withheld filled in) and credit kept. */
export function AcceptMatchForm({
  lineId,
  allocations,
  creditKept,
  label,
}: {
  lineId: string;
  allocations: PrefilledAllocation[];
  creditKept: string;
  label: string;
}) {
  const [state, action] = useActionState<PaymentFormState, FormData>(confirmPaymentAction, null);
  if (state?.ok) {
    return (
      <p role="status" className="m-0 text-sm font-medium" data-testid="accepted">
        {state.message}
      </p>
    );
  }
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label={label}
      className="flex flex-col gap-2"
    >
      <input type="hidden" name="intent" value="save" />
      <input type="hidden" name="lineId" value={lineId} />
      <input type="hidden" name="creditKept" value={creditKept} />
      {allocations.map((a, i) => (
        <span key={a.invoiceId} className="contents">
          <input type="hidden" name={`invoice${i + 1}`} value={a.invoiceId} />
          <input type="hidden" name={`amount${i + 1}`} value={a.amount} />
          <input type="hidden" name={`wht${i + 1}`} value={a.wht} />
          <input type="hidden" name={`vat${i + 1}`} value={a.vat} />
        </span>
      ))}
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      <SubmitButton pendingLabel="Recording…" className="self-start">
        Accept match
      </SubmitButton>
    </form>
  );
}

export function AllocationRows({
  state,
  rows,
  invoices,
  defaults,
  vatAllowed,
}: {
  state: PaymentFormState;
  rows: number;
  invoices: InvoiceOption[];
  defaults: PrefilledAllocation[];
  vatAllowed: boolean;
}) {
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <>
      {Array.from({ length: rows }, (_, k) => {
        const i = k + 1;
        const d = defaults[k];
        return (
          <fieldset key={i} className="m-0 flex flex-col gap-3 rounded-lg border border-line p-3">
            <legend className="px-1 text-[13px] font-medium">Invoice {i}</legend>
            <SelectField
              label="Invoice to allocate to"
              name={`invoice${i}`}
              placeholder={i === 1 ? "Choose an invoice" : "None"}
              options={invoices}
              defaultValue={valueOf(state, `invoice${i}`, d?.invoiceId ?? "")}
              error={errors?.[`invoice${i}`]}
            />
            <div className={GRID}>
              <Field
                label="Amount (₦)"
                name={`amount${i}`}
                inputMode="decimal"
                defaultValue={valueOf(state, `amount${i}`, d?.amount ?? "")}
                error={errors?.[`amount${i}`]}
              />
              <Field
                label="WHT deducted (₦)"
                name={`wht${i}`}
                inputMode="decimal"
                defaultValue={valueOf(state, `wht${i}`, d?.wht ?? "")}
                error={errors?.[`wht${i}`]}
              />
              {vatAllowed ? (
                <Field
                  label="VAT withheld (₦)"
                  name={`vat${i}`}
                  inputMode="decimal"
                  defaultValue={valueOf(state, `vat${i}`, d?.vat ?? "")}
                  error={errors?.[`vat${i}`]}
                />
              ) : null}
            </div>
          </fieldset>
        );
      })}
    </>
  );
}

/** Change: choose the invoices, the amounts, WHT and VAT withheld, and any credit kept. */
export function ChangeMatchForm({
  lineId,
  invoices,
  clients,
  defaults,
  defaultClientId,
  creditKept,
  rows = 3,
}: {
  lineId: string;
  invoices: InvoiceOption[];
  clients: InvoiceOption[];
  defaults: PrefilledAllocation[];
  defaultClientId: string | null;
  creditKept: string;
  rows?: number;
}) {
  return (
    <TwoStepForm
      action={confirmPaymentAction}
      hidden={{ lineId }}
      label="Change the match"
      previewLabel="Preview"
      confirmLabel="Record the payment"
      pendingLabel="Working it out…"
    >
      {(state) => {
        const errors = state && !state.ok ? state.fieldErrors : undefined;
        return (
          <>
            <AllocationRows
              state={state}
              rows={rows}
              invoices={invoices}
              defaults={defaults}
              vatAllowed
            />
            <div className={GRID}>
              <Field
                label="Keep as credit (₦)"
                name="creditKept"
                inputMode="decimal"
                defaultValue={valueOf(state, "creditKept", creditKept)}
                hint="What isn't allocated becomes the client's credit."
                error={errors?.creditKept}
              />
              <SelectField
                label="Client (when nothing is allocated)"
                name="clientId"
                placeholder="From the invoices"
                options={clients}
                defaultValue={valueOf(state, "clientId", defaultClientId ?? "")}
                error={errors?.clientId}
              />
            </div>
            <Field
              label="Note (optional)"
              name="reason"
              maxLength={500}
              defaultValue={valueOf(state, "reason")}
              error={errors?.reason}
            />
          </>
        );
      }}
    </TwoStepForm>
  );
}

/** Keep the whole credit as the client's credit (needs a client). */
export function KeepAsCreditForm({
  lineId,
  clients,
  defaultClientId,
}: {
  lineId: string;
  clients: InvoiceOption[];
  defaultClientId: string | null;
}) {
  return (
    <TwoStepForm
      action={keepAsCreditAction}
      hidden={{ lineId }}
      label="Keep as credit"
      previewLabel="Preview"
      confirmLabel="Keep as credit"
      pendingLabel="Working it out…"
    >
      {(state) => {
        const errors = state && !state.ok ? state.fieldErrors : undefined;
        return (
          <>
            <SelectField
              label="Client who paid"
              name="clientId"
              required
              placeholder="Choose the client"
              options={clients}
              defaultValue={valueOf(state, "clientId", defaultClientId ?? "")}
              error={errors?.clientId}
            />
            <Field
              label="Why"
              name="reason"
              required
              maxLength={500}
              defaultValue={valueOf(state, "reason", "Advance payment")}
              error={errors?.reason}
            />
          </>
        );
      }}
    </TwoStepForm>
  );
}

/** Allocate money a reversal put back to the client's open invoices. */
export function AllocatePaymentForm({
  paymentId,
  invoices,
}: {
  paymentId: string;
  invoices: InvoiceOption[];
}) {
  return (
    <TwoStepForm
      action={allocatePaymentAction}
      hidden={{ paymentId }}
      label="Allocate the rest"
      previewLabel="Preview"
      confirmLabel="Allocate"
      pendingLabel="Working it out…"
    >
      {(state) => {
        const errors = state && !state.ok ? state.fieldErrors : undefined;
        return (
          <>
            <AllocationRows state={state} rows={2} invoices={invoices} defaults={[]} vatAllowed />
            <Field
              label="Keep as credit (₦)"
              name="creditKept"
              inputMode="decimal"
              defaultValue={valueOf(state, "creditKept")}
              error={errors?.creditKept}
            />
          </>
        );
      }}
    </TwoStepForm>
  );
}

/** Reverse one allocation, with a reason. */
export function ReverseAllocationForm({
  allocationId,
  label,
}: {
  allocationId: string;
  label: string;
}) {
  return (
    <TwoStepForm
      action={reverseAllocationAction}
      hidden={{ allocationId }}
      label={label}
      previewLabel="Preview the reversal"
      confirmLabel="Reverse it"
      pendingLabel="Working it out…"
    >
      {(state) => (
        <Field
          label="Why"
          name="reason"
          required
          maxLength={500}
          defaultValue={valueOf(state, "reason")}
          error={state && !state.ok ? state.fieldErrors?.reason : undefined}
        />
      )}
    </TwoStepForm>
  );
}

/** Apply some of a client's credit to one of its open invoices. */
export function ApplyCreditForm({
  clientId,
  invoices,
}: {
  clientId: string;
  invoices: InvoiceOption[];
}) {
  return (
    <TwoStepForm
      action={applyCreditAction}
      hidden={{ clientId }}
      label="Apply credit"
      previewLabel="Preview"
      confirmLabel="Apply credit"
      pendingLabel="Working it out…"
    >
      {(state) => {
        const errors = state && !state.ok ? state.fieldErrors : undefined;
        return (
          <div className={GRID}>
            <SelectField
              label="Invoice"
              name="invoiceId"
              required
              placeholder="Choose an invoice"
              options={invoices}
              defaultValue={valueOf(state, "invoiceId")}
              error={errors?.invoiceId}
            />
            <Field
              label="Amount (₦)"
              name="amount"
              inputMode="decimal"
              required
              defaultValue={valueOf(state, "amount")}
              error={errors?.amount}
            />
          </div>
        );
      }}
    </TwoStepForm>
  );
}
