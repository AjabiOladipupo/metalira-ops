"use client";

import { Field, SelectField } from "@/components/form";
import { MoreFields } from "@/components/more-fields";
import { HAND_DAYS_BACK, HAND_METHOD_LABEL, HAND_METHODS } from "@/lib/billing/hand-payments";
import {
  checkHandCashAction,
  linkHandPaymentsAction,
  recordHandPaymentAction,
  replaceHandPaymentsAction,
  reverseHandPaymentAction,
  tellHandPaymentsApartAction,
  unlinkHandPaymentsAction,
  type PaymentFormState,
} from "@/server/business/collections/payment-actions";

import { TwoStepForm } from "../../invoices/_components/invoice-forms";
import {
  AllocationRows,
  GRID,
  valueOf,
  type InvoiceOption,
  type PrefilledAllocation,
} from "./payment-forms";

/**
 * Forms for payments entered by hand (slice 13.8): each shows what will change, then confirms
 * (`TwoStepForm`, which keeps what was typed when it is refused). The database checks every rule again.
 */

const errorsOf = (state: PaymentFormState) => (state && !state.ok ? state.fieldErrors : undefined);

/** "Mark as paid" on a posted invoice. */
export function MarkPaidForm({
  invoiceId,
  number,
  defaults,
  others,
  withholdsVat,
  deductsWht,
  today,
  earliest,
}: {
  invoiceId: string;
  number: string;
  /** What the client is expected to pay, with the tax it holds back. */
  defaults: { amount: string; wht: string; vat: string };
  /** The client's other invoices that owe something. */
  others: InvoiceOption[];
  withholdsVat: boolean;
  deductsWht: boolean;
  today: string;
  earliest: string;
}) {
  return (
    <TwoStepForm
      action={recordHandPaymentAction}
      hidden={{ invoice1: invoiceId }}
      label={`Mark ${number} as paid`}
      previewLabel="See what changes"
      confirmLabel="Mark as paid"
      pendingLabel="Working it out…"
      buttonClass="w-full"
    >
      {(state) => {
        const errors = errorsOf(state);
        const alike = valueOf(state, "alike");
        const otherRows = Array.from({ length: Math.min(others.length, 4) }, (_, k) => k + 2);
        const moreSet =
          valueOf(state, "note") !== "" ||
          otherRows.some((i) => valueOf(state, `invoice${i}`) !== "") ||
          (!deductsWht && valueOf(state, "wht1") !== "") ||
          Object.keys(errors ?? {}).some((k) => /^(note|(invoice|amount|wht|vat)[2-5])$/.test(k));
        return (
          <>
            <input type="hidden" name="owes" value={valueOf(state, "owes")} />
            <input type="hidden" name="alike" value={alike} />
            <SelectField
              label="How the client paid"
              name="method"
              required
              placeholder="Choose one"
              options={HAND_METHODS.map((m) => ({ value: m, label: HAND_METHOD_LABEL[m] }))}
              defaultValue={valueOf(state, "method")}
              error={errors?.method}
            />
            <Field
              label="Date paid"
              name="paidOn"
              type="date"
              required
              min={earliest}
              max={today}
              defaultValue={valueOf(state, "paidOn", today)}
              hint={`Up to ${HAND_DAYS_BACK} days back.`}
              error={errors?.paidOn}
            />
            <Field
              label="Amount received (₦)"
              name="amount1"
              inputMode="decimal"
              required
              defaultValue={valueOf(state, "amount1", defaults.amount)}
              hint="What reached you, after any tax the client held back."
              error={errors?.amount1}
            />
            {deductsWht ? (
              <Field
                label="WHT the client deducted (₦)"
                name="wht1"
                inputMode="decimal"
                defaultValue={valueOf(state, "wht1", defaults.wht)}
                hint="Empty if the client deducted none."
                error={errors?.wht1}
              />
            ) : null}
            {withholdsVat ? (
              <Field
                label="VAT the client withheld (₦)"
                name="vat1"
                inputMode="decimal"
                defaultValue={valueOf(state, "vat1", defaults.vat)}
                error={errors?.vat1}
              />
            ) : null}
            <MoreFields
              open={moreSet}
              attempt={state}
              summary={[
                ...(deductsWht ? [] : ["WHT deducted"]),
                ...(others.length > 0 ? ["other invoices this payment paid"] : []),
                "a note",
              ].join(", ")}
            >
              {deductsWht ? null : (
                <Field
                  label="WHT the client deducted (₦)"
                  name="wht1"
                  inputMode="decimal"
                  defaultValue={valueOf(state, "wht1")}
                  error={errors?.wht1}
                />
              )}
              {otherRows.map((i) => (
                <fieldset
                  key={i}
                  className="m-0 flex min-w-0 flex-col gap-3 rounded-lg border border-line p-3"
                >
                  <legend className="px-1 text-[13px] font-medium">Also paid</legend>
                  <SelectField
                    label="Invoice"
                    name={`invoice${i}`}
                    placeholder="None"
                    options={others}
                    defaultValue={valueOf(state, `invoice${i}`)}
                    error={errors?.[`invoice${i}`]}
                  />
                  <div className={GRID}>
                    <Field
                      label="Amount (₦)"
                      name={`amount${i}`}
                      inputMode="decimal"
                      defaultValue={valueOf(state, `amount${i}`)}
                      error={errors?.[`amount${i}`]}
                    />
                    <Field
                      label="WHT deducted (₦)"
                      name={`wht${i}`}
                      inputMode="decimal"
                      defaultValue={valueOf(state, `wht${i}`)}
                      error={errors?.[`wht${i}`]}
                    />
                    {withholdsVat ? (
                      <Field
                        label="VAT withheld (₦)"
                        name={`vat${i}`}
                        inputMode="decimal"
                        defaultValue={valueOf(state, `vat${i}`)}
                        error={errors?.[`vat${i}`]}
                      />
                    ) : null}
                  </div>
                </fieldset>
              ))}
              <Field
                label="Note"
                name="note"
                maxLength={500}
                defaultValue={valueOf(state, "note")}
                hint="No account numbers."
                error={errors?.note}
              />
            </MoreFields>
            {alike !== "" ? (
              <label className="flex items-start gap-2.5 text-sm">
                <input
                  type="checkbox"
                  name="different"
                  value={alike}
                  defaultChecked={valueOf(state, "different") === alike}
                  className="mt-0.5 size-4 shrink-0"
                />
                This is a different payment from the one of the same amount
              </label>
            ) : null}
          </>
        );
      }}
    </TwoStepForm>
  );
}

export function ReverseHandForm({ paymentId, label }: { paymentId: string; label: string }) {
  return (
    <TwoStepForm
      action={reverseHandPaymentAction}
      hidden={{ paymentId }}
      label={label}
      previewLabel="See what changes"
      confirmLabel="Reverse the entry"
      pendingLabel="Working it out…"
    >
      {(state) => <Why state={state} />}
    </TwoStepForm>
  );
}

function Why({ state, fallback }: { state: PaymentFormState; fallback?: string }) {
  return (
    <Field
      label="Why"
      name="reason"
      required
      maxLength={500}
      defaultValue={valueOf(state, "reason", fallback)}
      error={errorsOf(state)?.reason}
    />
  );
}

export function CheckCashForm({ paymentId, label }: { paymentId: string; label: string }) {
  return (
    <TwoStepForm
      action={checkHandCashAction}
      hidden={{ paymentId }}
      label={label}
      previewLabel="Cash checked"
      confirmLabel="Yes, the company has it"
      pendingLabel="Saving…"
    />
  );
}

/** "It's the same payment": the credit is what was entered by hand. */
export function LinkHandForm({ lineId, paymentIds }: { lineId: string; paymentIds: string[] }) {
  return (
    <TwoStepForm
      action={linkHandPaymentsAction}
      hidden={{ lineId, paymentIds: paymentIds.join(",") }}
      label="It's the same payment"
      previewLabel="It's the same payment"
      confirmLabel="Yes, link them"
      pendingLabel="Checking…"
    >
      {(state) =>
        errorsOf(state)?.otherClient || valueOf(state, "otherClient") === "on" ? (
          <label className="flex items-start gap-2.5 text-sm">
            <input
              type="checkbox"
              name="otherClient"
              defaultChecked={valueOf(state, "otherClient") === "on"}
              className="mt-0.5 size-4 shrink-0"
            />
            I checked: this client paid it
          </label>
        ) : null
      }
    </TwoStepForm>
  );
}

export function ApartHandForm({ lineId, paymentIds }: { lineId: string; paymentIds: string[] }) {
  return (
    <TwoStepForm
      action={tellHandPaymentsApartAction}
      hidden={{ lineId, paymentIds: paymentIds.join(",") }}
      label="It's a different payment"
      previewLabel="It's a different payment"
      confirmLabel="Yes, both count"
      pendingLabel="Checking…"
    />
  );
}

/** "Use the bank's figures instead": the entry is reversed and the credit confirmed. */
export function ReplaceHandForm({
  lineId,
  paymentIds,
  clientId,
  invoices,
  defaults,
  creditKept,
}: {
  lineId: string;
  paymentIds: string[];
  clientId: string;
  invoices: InvoiceOption[];
  defaults: PrefilledAllocation[];
  creditKept: string;
}) {
  return (
    <TwoStepForm
      action={replaceHandPaymentsAction}
      hidden={{ lineId, paymentIds: paymentIds.join(","), clientId }}
      label="Use the bank's figures instead"
      previewLabel="See what changes"
      confirmLabel="Use the bank's figures"
      pendingLabel="Working it out…"
    >
      {(state) => (
        <>
          <AllocationRows
            state={state}
            rows={Math.max(defaults.length, 1)}
            invoices={invoices}
            defaults={defaults}
            vatAllowed
          />
          <Field
            label="Keep as credit (₦)"
            name="creditKept"
            inputMode="decimal"
            defaultValue={valueOf(state, "creditKept", creditKept)}
            hint="What isn't allocated becomes the client's credit."
            error={errorsOf(state)?.creditKept}
          />
          <Why state={state} fallback="The bank shows a different amount" />
        </>
      )}
    </TwoStepForm>
  );
}

export function UnlinkHandForm({ lineId }: { lineId: string }) {
  return (
    <TwoStepForm
      action={unlinkHandPaymentsAction}
      hidden={{ lineId }}
      label="Undo the link"
      previewLabel="See what changes"
      confirmLabel="Undo the link"
      pendingLabel="Working it out…"
    >
      {(state) => <Why state={state} />}
    </TwoStepForm>
  );
}
