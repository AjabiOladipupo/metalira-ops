"use client";

import { useState } from "react";

import { Field, SelectField } from "@/components/form";
import {
  addDeductionAction,
  createDepositAction,
  depositFromCreditAction,
  removeDeductionAction,
  type InvoiceFormState,
} from "@/server/business/invoicing/invoice-actions";

import { TwoStepForm } from "./invoice-forms";

/**
 * Deposits and the final invoice (Freelancer pack FP.5). Every change takes two presses, as on
 * the other invoice forms: the first shows the server's preview, the second confirms.
 */

type Option = { value: string; label: string };

const GRID = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] items-start gap-4";

const valueOf = (state: InvoiceFormState, name: string, fallback = "") =>
  state?.values?.[name] ?? fallback;

function ServiceFields({
  state,
  serviceTypes,
}: {
  state: InvoiceFormState;
  serviceTypes: Option[];
}) {
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <>
      <Field
        label="Advance Deposit for"
        name="service"
        required
        maxLength={200}
        defaultValue={valueOf(state, "service")}
        hint="The service, as it prints after “Advance Deposit for”."
        error={errors?.service}
      />
      <div className={GRID}>
        <SelectField
          label="Service type"
          name="serviceType"
          required
          defaultValue={valueOf(state, "serviceType", "services")}
          options={serviceTypes}
          error={errors?.serviceType}
        />
        <Field
          label="WHT rate (%)"
          name="whtRate"
          inputMode="decimal"
          defaultValue={valueOf(state, "whtRate")}
          hint="Leave empty for the service type's rate."
          error={errors?.whtRate}
        />
      </div>
    </>
  );
}

/** "New deposit invoice": a fixed amount, or a percentage of a sum the person enters. */
export function NewDepositForm({
  contracts,
  serviceTypes,
}: {
  contracts: Option[];
  serviceTypes: Option[];
}) {
  return (
    <TwoStepForm
      action={createDepositAction}
      hidden={{}}
      label="New deposit invoice"
      previewLabel="Preview the deposit"
      confirmLabel="Draft the deposit invoice"
      pendingLabel="Working it out…"
    >
      {(state) => (
        <NewDepositFields state={state} contracts={contracts} serviceTypes={serviceTypes} />
      )}
    </TwoStepForm>
  );
}

function NewDepositFields({
  state,
  contracts,
  serviceTypes,
}: {
  state: InvoiceFormState;
  contracts: Option[];
  serviceTypes: Option[];
}) {
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const [basis, setBasis] = useState(valueOf(state, "basis", "percent"));
  return (
    <>
      <SelectField
        label="Contract"
        name="contractId"
        required
        defaultValue={valueOf(state, "contractId", contracts[0]?.value ?? "")}
        options={contracts}
        error={errors?.contractId}
      />
      <ServiceFields state={state} serviceTypes={serviceTypes} />
      <fieldset className="m-0 flex flex-col gap-3 rounded-xl border border-line p-4">
        <legend className="px-1 text-[13px] font-medium">Deposit before VAT</legend>
        <div className="flex flex-wrap gap-4 text-sm">
          <label className="flex items-center gap-2">
            <input
              data-kept
              type="radio"
              name="basis"
              value="percent"
              checked={basis === "percent"}
              onChange={() => setBasis("percent")}
              className="size-4 accent-foreground"
            />
            A percentage of the contract sum
          </label>
          <label className="flex items-center gap-2">
            <input
              data-kept
              type="radio"
              name="basis"
              value="amount"
              checked={basis === "amount"}
              onChange={() => setBasis("amount")}
              className="size-4 accent-foreground"
            />
            A fixed amount
          </label>
        </div>
        {basis === "percent" ? (
          <div className={GRID}>
            <Field
              label="Contract sum before VAT (₦)"
              name="base"
              inputMode="decimal"
              required
              defaultValue={valueOf(state, "base")}
              error={errors?.base}
            />
            <Field
              label="Deposit (%)"
              name="percent"
              inputMode="decimal"
              required
              defaultValue={valueOf(state, "percent", "50")}
              error={errors?.percent}
            />
          </div>
        ) : (
          <Field
            label="Deposit before VAT (₦)"
            name="amount"
            inputMode="decimal"
            required
            defaultValue={valueOf(state, "amount")}
            error={errors?.amount}
          />
        )}
        <p className="m-0 text-xs text-fg-muted">
          VAT is charged on the deposit now. The final invoice deducts it, so VAT and WHT there are
          on the balance only.
        </p>
      </fieldset>
    </>
  );
}

/** "Deposit for this payment" on an unmatched statement credit (Collections). */
export function DepositFromCreditForm({
  statementLineId,
  contracts,
  serviceTypes,
}: {
  statementLineId: string;
  contracts: Option[];
  serviceTypes: Option[];
}) {
  return (
    <TwoStepForm
      action={depositFromCreditAction}
      hidden={{ statementLineId }}
      label="Deposit invoice for this payment"
      previewLabel="Preview the deposit invoice"
      confirmLabel="Draft the deposit invoice"
      pendingLabel="Working it out…"
      buttonClass="h-9 w-auto self-start px-3 text-[13px]"
    >
      {(state) => {
        const errors = state && !state.ok ? state.fieldErrors : undefined;
        return (
          <>
            <SelectField
              label="Contract"
              name="contractId"
              required
              defaultValue={valueOf(state, "contractId", contracts[0]?.value ?? "")}
              options={contracts}
              error={errors?.contractId}
            />
            <ServiceFields state={state} serviceTypes={serviceTypes} />
          </>
        );
      }}
    </TwoStepForm>
  );
}

/** "Deduct a deposit" on a regular draft of the deposit's contract. */
export function DeductDepositForm({
  invoiceId,
  expectedSha,
  deposits,
}: {
  invoiceId: string;
  expectedSha: string;
  deposits: Option[];
}) {
  return (
    <TwoStepForm
      action={addDeductionAction}
      hidden={{ invoiceId, expectedSha }}
      label="Deduct a deposit"
      previewLabel="Preview the deduction"
      confirmLabel="Deduct the deposit"
      pendingLabel="Working it out…"
    >
      {(state) => {
        const errors = state && !state.ok ? state.fieldErrors : undefined;
        return (
          <div className={GRID}>
            <SelectField
              label="Deposit"
              name="depositInvoiceId"
              required
              defaultValue={valueOf(state, "depositInvoiceId", deposits[0]?.value ?? "")}
              options={deposits}
              error={errors?.depositInvoiceId}
            />
            <Field
              label="Part to deduct before VAT (₦)"
              name="amount"
              inputMode="decimal"
              defaultValue={valueOf(state, "amount")}
              hint="Leave empty for all that is paid and left."
              error={errors?.amount}
            />
          </div>
        );
      }}
    </TwoStepForm>
  );
}

export function RemoveDeductionForm({
  invoiceId,
  expectedSha,
  depositInvoiceId,
  description,
}: {
  invoiceId: string;
  expectedSha: string;
  depositInvoiceId: string;
  description: string;
}) {
  return (
    <TwoStepForm
      action={removeDeductionAction}
      hidden={{ invoiceId, expectedSha, depositInvoiceId }}
      label={`Remove ${description}`}
      previewLabel="Remove"
      confirmLabel="Remove the deduction"
      pendingLabel="Removing…"
      buttonClass="h-9 w-auto self-start px-3 text-[13px]"
    />
  );
}
