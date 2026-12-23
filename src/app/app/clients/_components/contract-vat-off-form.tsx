"use client";

import { useActionState, useState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { VAT_OFF_BASIS_LABELS, vatOffWording, type VatOffBasis } from "@/lib/billing/vat";
import { keepForm } from "@/lib/keep-form";
import { setContractVatOffAction } from "@/server/business/invoicing/billing-settings-actions";
import type { CompanyFormState } from "@/server/identity/company-form-state";

type Choice = VatOffBasis | "none";

const OPTIONS: { value: Choice; label: string }[] = [
  { value: "none", label: "No reason recorded" },
  { value: "exempt_supply", label: VAT_OFF_BASIS_LABELS.exempt_supply },
  { value: "other", label: VAT_OFF_BASIS_LABELS.other },
];

/**
 * Why a standard contract with VAT switched off charges none (slice AC.1, the accountant's answer
 * 9). "Exempt supply" prints "VAT Exempt Supply" on the invoice; another reason prints as
 * written. Invoices posted from now print it; posted invoices keep what they printed. Owner,
 * admin and Finance.
 */
export function ContractVatOffForm({
  contractId,
  basis,
  note,
}: {
  contractId: string;
  basis: VatOffBasis | null;
  note: string | null;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(setContractVatOffAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const typed = (state && !state.ok ? state.values?.basis : undefined) as Choice | undefined;
  const [chosen, setChosen] = useState<Choice>(typed ?? basis ?? "none");
  const [typedNote, setTypedNote] = useState<string>(
    state && !state.ok ? (state.values?.note ?? "") : (note ?? ""),
  );
  const printed = chosen === "none" ? null : vatOffWording(chosen, typedNote.trim() || null);

  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Why VAT isn't charged"
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="contractId" value={contractId} />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] items-start gap-4">
        <SelectField
          label="Why VAT isn't charged"
          name="basis"
          options={OPTIONS}
          value={chosen}
          onChange={(e) => setChosen(e.currentTarget.value as Choice)}
          error={errors?.basis}
        />
        {chosen !== "none" ? (
          <Field
            label={chosen === "other" ? "Reason printed on invoices" : "Note after it (optional)"}
            name="note"
            required={chosen === "other"}
            maxLength={200}
            value={typedNote}
            onChange={(e) => setTypedNote(e.currentTarget.value)}
            error={errors?.note}
          />
        ) : null}
        <Field
          label="Why you're changing it"
          name="reason"
          required
          maxLength={500}
          placeholder="Accountant's advice of 4 Dec 2026"
          defaultValue={state && !state.ok ? (state.values?.reason ?? "") : ""}
          error={errors?.reason}
        />
      </div>
      <p className="m-0 text-[13px] text-fg-muted" data-testid="vat-off-printed">
        {printed ? `Invoices print: ${printed}` : "Invoices print no VAT wording."}
      </p>
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      {state?.ok ? (
        <p role="status" className="m-0 text-sm">
          {state.message}
        </p>
      ) : null}
      <SubmitButton pendingLabel="Saving…" className="sm:w-auto sm:self-start sm:px-5">
        Save
      </SubmitButton>
    </form>
  );
}
