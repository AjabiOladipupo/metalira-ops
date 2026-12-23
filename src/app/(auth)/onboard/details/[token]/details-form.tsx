"use client";

import { useActionState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { NIGERIAN_BANKS } from "@/lib/banks";
import { keepForm } from "@/lib/keep-form";
import {
  CHECK_LABELS,
  DETAIL_SECTION_LABELS,
  type DetailCheckKind,
  type DetailSection,
} from "@/lib/worker-details";
import { submitWorkerDetailsAction } from "@/server/people/detail-links-public-actions";

const BANK_OPTIONS = [...NIGERIAN_BANKS]
  .sort((a, b) => a.name.localeCompare(b.name))
  .map((bank) => ({ value: bank.code, label: bank.name }));

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-4 border-0 border-t border-line p-0 pt-5">
      <legend className="float-left mb-1 w-full type-h3">{title}</legend>
      {children}
    </fieldset>
  );
}

/**
 * The public form behind a details link (slice 11.11). It shows only the sections that were asked
 * for; the database drops anything else. The first field is what proves the link is theirs: the
 * phone number the company holds, or their staff ID.
 */
export function WorkerDetailsForm({
  token,
  sections,
  checkKind,
}: {
  token: string;
  sections: readonly DetailSection[];
  checkKind: DetailCheckKind;
}) {
  const [state, action] = useActionState(submitWorkerDetailsAction, null);
  const failed = state && !state.ok ? state : null;
  const v = failed?.values ?? {};
  const e = failed?.fieldErrors ?? {};
  const check = CHECK_LABELS[checkKind];
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      noValidate
      aria-label="Your details"
      className="flex flex-col gap-4"
    >
      <input type="hidden" name="token" value={token} />
      <Field
        label={check.label}
        name="check"
        type={checkKind === "phone" ? "tel" : "text"}
        inputMode={checkKind === "phone" ? "tel" : "text"}
        autoComplete={checkKind === "phone" ? "tel" : "off"}
        hint={`${check.hint} This shows the link is yours.`}
        required
        error={e.check}
      />
      {sections.includes("personal") ? (
        <Section title={DETAIL_SECTION_LABELS.personal}>
          <Field
            label="Date of birth"
            name="dateOfBirth"
            type="date"
            defaultValue={v.dateOfBirth ?? ""}
            error={e.dateOfBirth}
          />
          <Field
            label="Home address"
            name="homeAddress"
            autoComplete="street-address"
            defaultValue={v.homeAddress ?? ""}
            error={e.homeAddress}
          />
          <Field
            label="Emergency contact name"
            name="nextOfKinName"
            defaultValue={v.nextOfKinName ?? ""}
            error={e.nextOfKinName}
          />
          <Field
            label="Emergency contact phone"
            name="nextOfKinPhone"
            type="tel"
            inputMode="tel"
            defaultValue={v.nextOfKinPhone ?? ""}
            error={e.nextOfKinPhone}
          />
        </Section>
      ) : null}
      {sections.includes("tax") ? (
        <Section title={DETAIL_SECTION_LABELS.tax}>
          <Field
            label="NIN"
            name="nin"
            inputMode="numeric"
            autoComplete="off"
            hint="11 digits. Only the people who run your pay can see it."
            error={e.nin}
          />
          <Field
            label="State you pay tax in"
            name="taxState"
            defaultValue={v.taxState ?? ""}
            error={e.taxState}
          />
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              name="nhfOptIn"
              value="true"
              defaultChecked={v.nhfOptIn === "true"}
              className="mt-0.5 size-5 shrink-0"
            />
            <span>I contribute to the National Housing Fund (NHF)</span>
          </label>
        </Section>
      ) : null}
      {sections.includes("pension") ? (
        <Section title={DETAIL_SECTION_LABELS.pension}>
          <Field
            label="Pension fund (PFA)"
            name="pfaName"
            defaultValue={v.pfaName ?? ""}
            error={e.pfaName}
          />
          <Field
            label="RSA PIN"
            name="rsaPin"
            autoComplete="off"
            placeholder="PEN100012344421"
            error={e.rsaPin}
          />
        </Section>
      ) : null}
      {sections.includes("bank") ? (
        <Section title={DETAIL_SECTION_LABELS.bank}>
          <SelectField
            label="Bank"
            name="bankCode"
            options={BANK_OPTIONS}
            placeholder="Choose your bank"
            defaultValue={v.bankCode ?? ""}
            error={e.bankCode}
          />
          <Field
            label="Account number"
            name="bankAccountNumber"
            inputMode="numeric"
            autoComplete="off"
            hint="10 digits. A second person at your company checks it before it is used."
            error={e.bankAccountNumber}
          />
          <Field
            label="Name on the account"
            name="accountName"
            defaultValue={v.accountName ?? ""}
            error={e.accountName}
          />
        </Section>
      ) : null}
      <p className="m-0 text-xs text-fg-muted">
        Fill in what you can and leave the rest blank. Your company checks what you send before it
        is used.
      </p>
      <FormAlert message={failed?.formError} />
      <SubmitButton pendingLabel="Sending…" size="lg">
        Send my details
      </SubmitButton>
    </form>
  );
}
