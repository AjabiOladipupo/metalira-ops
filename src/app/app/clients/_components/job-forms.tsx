"use client";

import Link from "next/link";
import { useActionState, useState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import { cancelJobAction, recordJobAction } from "@/server/business/invoicing/job-actions";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { keepForm } from "@/lib/keep-form";

/**
 * "Record a completed job" and "Cancel job" (slice 6.1) on a per_job contract. The database
 * checks everything again (the contract, the date, the site, the job rate in force that day) and
 * its refusal shows here. A services company's job needs no site (Freelancer pack FP.2): with no
 * sites on the contract the picker is hidden, and with some it is optional ("No fixed site").
 */

export function RecordJobForm({
  clientId,
  contractId,
  sites,
  rates,
  workers,
  today,
  minDate,
  maxDate,
  back,
  noFixedSite = false,
}: {
  clientId: string;
  contractId: string;
  sites: { value: string; label: string }[];
  /** A services company: the site may be left out. */
  noFixedSite?: boolean;
  rates: { value: string; label: string }[];
  workers: { value: string; label: string }[];
  today: string;
  minDate: string | null;
  maxDate: string;
  back: string;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(recordJobAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const values = state?.values ?? {};
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      noValidate
      aria-label="Record a completed job"
      className="flex max-w-[720px] flex-col gap-6"
    >
      <input type="hidden" name="clientId" value={clientId} />
      <input type="hidden" name="contractId" value={contractId} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Day done"
          name="workDate"
          type="date"
          min={minDate ?? undefined}
          max={maxDate}
          defaultValue={values.workDate ?? today}
          error={errors?.workDate}
          required
        />
        {noFixedSite ? (
          sites.length > 0 ? (
            <SelectField
              label="Site (optional)"
              name="siteId"
              options={sites}
              defaultValue={values.siteId ?? ""}
              placeholder="No fixed site"
              error={errors?.siteId}
            />
          ) : null
        ) : (
          <SelectField
            label="Site"
            name="siteId"
            options={sites}
            defaultValue={values.siteId ?? (sites.length === 1 ? sites[0]?.value : "")}
            placeholder={sites.length === 1 ? undefined : "Choose a site"}
            error={errors?.siteId}
            required
          />
        )}
        <SelectField
          label="Job rate"
          name="rateKey"
          options={rates}
          defaultValue={values.rateKey ?? (rates.length === 1 ? rates[0]?.value : "")}
          placeholder={rates.length === 1 ? undefined : "Choose the job rate"}
          hint="Billed at the rate card in force on the day done."
          error={errors?.rateKey}
          required
        />
        <Field
          label="How many"
          name="quantity"
          type="number"
          inputMode="numeric"
          min={1}
          max={10000}
          step={1}
          defaultValue={values.quantity ?? "1"}
          error={errors?.quantity}
          required
        />
      </div>
      <Field
        label="Description"
        name="description"
        maxLength={300}
        placeholder="Deep clean, floors 1 to 3"
        hint="Printed on the invoice line."
        defaultValue={values.description ?? ""}
        error={errors?.description}
        required
      />
      <SelectField
        label="Who did it (optional)"
        name="workerId"
        options={workers}
        defaultValue={values.workerId ?? ""}
        placeholder="Not named"
        error={errors?.workerId}
      />
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Recording…" className="w-auto px-5">
          Record job
        </SubmitButton>
        <Button asChild variant="outline" className="h-11 px-4">
          <Link href={back}>Cancel</Link>
        </Button>
      </div>
    </form>
  );
}

export function CancelJobForm({
  clientId,
  contractId,
  workUnitId,
  label,
}: {
  clientId: string;
  contractId: string;
  workUnitId: string;
  label: string;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(cancelJobAction, null);
  const [open, setOpen] = useState(false);
  if (state?.ok) return <span className="text-[13px] text-fg-muted">Cancelled</span>;
  if (!open) {
    return (
      <Button
        type="button"
        variant="outline"
        className="h-9 px-3"
        onClick={() => setOpen(true)}
        aria-label={`Cancel ${label}`}
      >
        Cancel job
      </Button>
    );
  }
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      noValidate
      aria-label={`Cancel ${label}`}
      className="flex flex-col gap-2"
    >
      <input type="hidden" name="clientId" value={clientId} />
      <input type="hidden" name="contractId" value={contractId} />
      <input type="hidden" name="workUnitId" value={workUnitId} />
      <Field
        label="Why cancel it?"
        name="reason"
        maxLength={500}
        placeholder="Recorded twice"
        error={state && !state.ok ? state.fieldErrors?.reason : undefined}
        required
      />
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      <div className="flex flex-wrap gap-2">
        <SubmitButton pendingLabel="Cancelling…" className="w-auto px-4">
          Cancel job
        </SubmitButton>
        <Button
          type="button"
          variant="outline"
          className="h-11 px-4"
          onClick={() => setOpen(false)}
        >
          Keep it
        </Button>
      </div>
    </form>
  );
}
