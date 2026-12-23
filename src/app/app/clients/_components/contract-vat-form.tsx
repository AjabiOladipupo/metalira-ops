"use client";

import { useActionState, useState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import {
  CONTRACT_VAT_TREATMENTS,
  CONTRACT_VAT_TREATMENT_LABELS,
  VAT_REFERENCE_LABELS,
  type ContractVatTreatment,
} from "@/lib/billing/vat";
import { keepForm } from "@/lib/keep-form";
import { setContractVatAction } from "@/server/business/invoicing/billing-settings-actions";
import type { CompanyFormState } from "@/server/identity/company-form-state";

const OPTIONS = CONTRACT_VAT_TREATMENTS.map((t) => ({
  value: t,
  label: CONTRACT_VAT_TREATMENT_LABELS[t],
}));

/**
 * A contract's VAT treatment (slice 6.0, the accountant's answers): standard 7.5%, exempt for a
 * diplomatic mission or zero-rated for a humanitarian project. The last two need the reference
 * number, which prints on the invoice. Owner, admin and finance.
 */
export function ContractVatForm({
  contractId,
  treatment,
  reference,
}: {
  contractId: string;
  treatment: ContractVatTreatment;
  reference: string | null;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(setContractVatAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const typedTreatment = (state && !state.ok ? state.values?.treatment : undefined) as
    ContractVatTreatment | undefined;
  const [chosen, setChosen] = useState<ContractVatTreatment>(typedTreatment ?? treatment);

  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="VAT treatment"
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="contractId" value={contractId} />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] items-start gap-4">
        <SelectField
          label="VAT treatment"
          name="treatment"
          options={OPTIONS}
          value={chosen}
          onChange={(e) => setChosen(e.currentTarget.value as ContractVatTreatment)}
          error={errors?.treatment}
        />
        {chosen !== "standard" ? (
          <Field
            label={VAT_REFERENCE_LABELS[chosen]}
            name="reference"
            required
            maxLength={100}
            defaultValue={state && !state.ok ? (state.values?.reference ?? "") : (reference ?? "")}
            error={errors?.reference}
          />
        ) : null}
        <Field
          label="Reason"
          name="reason"
          required
          maxLength={500}
          placeholder="Mission's exemption letter of 2 Dec 2026"
          defaultValue={state && !state.ok ? (state.values?.reason ?? "") : ""}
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
        Save VAT treatment
      </SubmitButton>
    </form>
  );
}
