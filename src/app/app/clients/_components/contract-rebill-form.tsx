"use client";

import { useActionState } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import { setContractRebillTermsAction } from "@/server/business/invoicing/rebill-terms-actions";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { keepForm } from "@/lib/keep-form";

/**
 * A contract's rebill terms (slice 7.4): the markup on rebillable costs and whether materials
 * issued to its sites are rebilled, from a date (today up to a year ahead). Each save is a new
 * dated version; drafts made from that date use it. Owner, super admin and Finance.
 */
export function ContractRebillForm({
  contractId,
  today,
  markup,
  materials,
}: {
  contractId: string;
  today: string;
  /** The markup in force today, as a percent ("0", "12.5"). */
  markup: string;
  materials: boolean;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(
    setContractRebillTermsAction,
    null,
  );
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const typed = state && !state.ok ? state.values : undefined;

  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Rebill terms"
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="contractId" value={contractId} />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] items-start gap-4">
        <Field
          label="Markup on costs (%)"
          name="markup"
          inputMode="decimal"
          required
          maxLength={6}
          hint="0 bills each cost as it was paid"
          defaultValue={typed?.markup ?? markup}
          error={errors?.markup}
        />
        <Field
          label="From"
          name="effectiveFrom"
          type="date"
          required
          min={today}
          defaultValue={typed?.effectiveFrom ?? today}
          error={errors?.effectiveFrom}
        />
        <Field
          label="Why you're changing it"
          name="reason"
          required
          maxLength={500}
          placeholder="Agreed with the client on 10 Dec 2026"
          defaultValue={typed?.reason ?? ""}
          error={errors?.reason}
        />
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          name="materials"
          defaultChecked={typed ? typed.materials === "on" : materials}
          className="mt-0.5 size-4 shrink-0"
        />
        <span>Bill materials issued to this contract&apos;s sites, at cost plus the markup</span>
      </label>
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      {state?.ok ? (
        <p role="status" className="m-0 text-sm">
          {state.message}
        </p>
      ) : null}
      <SubmitButton pendingLabel="Saving…" className="sm:w-auto sm:self-start sm:px-5">
        Save rebill terms
      </SubmitButton>
    </form>
  );
}
