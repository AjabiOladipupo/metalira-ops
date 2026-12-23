"use client";

import { useActionState, useState } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import { NO_REFUND_LINE } from "@/lib/subscriptions/cancel";
import { cn } from "@/lib/utils";
import {
  buyLiraPackAction,
  cancelPlanAction,
  choosePlanAction,
  extendTrialAction,
  payInvoiceAction,
  startPlanNowAction,
  undoCancelAction,
} from "@/server/billing/subscription-actions";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { keepForm } from "@/lib/keep-form";

export interface PlanOption {
  code: string;
  name: string;
  summary: string;
  /** "₦25,000 + ₦1,200 a worker a month + VAT", worked out on the server. */
  priceLine: string;
  /** "₦250,000 a year + committed workers" or similar. */
  annualLine: string;
  includesWorkers: boolean;
}

/** The owner chooses the plan and billing for the next invoice (slice 9.4). */
export function ChoosePlanForm({
  options,
  current,
}: {
  options: PlanOption[];
  current: { planCode: string; cycle: string; committedWorkers: number | null };
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(choosePlanAction, null);
  const [plan, setPlan] = useState(state?.values?.planCode ?? current.planCode);
  const [cycle, setCycle] = useState(state?.values?.cycle ?? current.cycle);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const chosen = options.find((o) => o.code === plan);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      noValidate
      aria-label="Choose a plan"
      className="flex flex-col gap-5"
    >
      <fieldset className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
        <legend className="mb-3 text-[13px] font-medium">Plan</legend>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {options.map((o) => (
            <label
              key={o.code}
              className={cn(
                "flex cursor-pointer flex-col gap-1.5 rounded-xl border border-line bg-background p-4 text-foreground",
                "has-checked:border-foreground has-checked:bg-foreground has-checked:text-background",
                "has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-signal",
              )}
            >
              <input
                data-kept
                type="radio"
                name="planCode"
                value={o.code}
                checked={plan === o.code}
                onChange={() => setPlan(o.code)}
                className="sr-only"
              />
              <span className="font-display text-lg font-bold">{o.name}</span>
              <span className="text-[13px] opacity-85">{o.summary}</span>
              <span className="text-sm font-semibold">{o.priceLine}</span>
            </label>
          ))}
        </div>
        {errors?.planCode ? <p className="m-0 text-xs font-medium">{errors.planCode}</p> : null}
      </fieldset>

      <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
        <legend className="mb-2 text-[13px] font-medium">Billing</legend>
        <label className="flex items-start gap-2 text-sm">
          <input
            data-kept
            type="radio"
            name="cycle"
            value="monthly"
            checked={cycle === "monthly"}
            onChange={() => setCycle("monthly")}
            className="mt-0.5 size-4 shrink-0"
          />
          <span>
            Monthly: the company fee for the month ahead and last month&apos;s active workers.
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input
            data-kept
            type="radio"
            name="cycle"
            value="annual"
            checked={cycle === "annual"}
            onChange={() => setCycle("annual")}
            className="mt-0.5 size-4 shrink-0"
          />
          <span>
            Annual: 12 months for the price of 10, paid in advance.{" "}
            {chosen ? <span className="text-fg-muted">{chosen.annualLine}</span> : null}
          </span>
        </label>
      </fieldset>

      {cycle === "annual" && chosen?.includesWorkers ? (
        <Field
          label="Workers you commit to for the year"
          name="committedWorkers"
          type="number"
          inputMode="numeric"
          min={0}
          max={1000000}
          defaultValue={state?.values?.committedWorkers ?? current.committedWorkers ?? undefined}
          hint="Active workers above this are billed each month at the plan's rate. Nothing is refunded for fewer."
          error={errors?.committedWorkers}
          className="sm:w-72"
        />
      ) : null}

      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Saving…" className="w-auto px-5">
          Save plan
        </SubmitButton>
        <p role="status" className="m-0 text-sm text-fg-muted">
          {state?.ok ? state.message : null}
        </p>
      </div>
    </form>
  );
}

function OneButtonForm({
  action,
  label,
  pendingLabel,
  ariaLabel,
}: {
  action: () => Promise<CompanyFormState>;
  label: string;
  pendingLabel: string;
  ariaLabel: string;
}) {
  const [state, run] = useActionState<CompanyFormState, FormData>(() => action(), null);
  return (
    <form
      action={run}
      onReset={keepForm(state)}
      aria-label={ariaLabel}
      className="flex flex-col gap-2"
    >
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel={pendingLabel} className="w-auto px-5">
          {label}
        </SubmitButton>
        <p role="status" className="m-0 text-sm text-fg-muted">
          {state?.ok ? state.message : null}
        </p>
      </div>
    </form>
  );
}

export function ExtendTrialForm() {
  return (
    <OneButtonForm
      action={extendTrialAction}
      label="Extend the trial by 15 days"
      pendingLabel="Extending…"
      ariaLabel="Extend the trial"
    />
  );
}

/** Review M4: end the trial now and start the chosen plan (owner only). */
export function StartPlanNowForm() {
  return (
    <OneButtonForm
      action={startPlanNowAction}
      label="Start my plan now"
      pendingLabel="Starting…"
      ariaLabel="Start the paid plan now"
    />
  );
}

/**
 * Slice 11.16: "Cancel my plan", with a confirm step that says what happens (the date, read-only
 * after it, nothing deleted, no refund for part of a period). Owners only; the database checks.
 */
export function CancelPlanForm({ keepLine }: { keepLine: string }) {
  const [asking, setAsking] = useState(false);
  const [state, run] = useActionState<CompanyFormState, FormData>(() => cancelPlanAction(), null);
  if (!asking) {
    return (
      <div className="flex flex-col gap-2">
        <FormAlert message={state && !state.ok ? state.formError : undefined} />
        <Button
          type="button"
          variant="outline"
          className="h-11 w-auto self-start rounded-lg px-5"
          onClick={() => setAsking(true)}
        >
          Cancel my plan
        </Button>
      </div>
    );
  }
  return (
    <form
      action={run}
      onReset={keepForm(state)}
      aria-label="Cancel my plan"
      className="flex flex-col gap-3"
    >
      <div
        role="alertdialog"
        aria-label="Confirm cancelling the plan"
        data-testid="cancel-plan-confirm"
        className="flex flex-col gap-3 rounded-xl bg-surface p-4"
      >
        <p className="m-0 text-[15px] font-semibold">Cancel your plan?</p>
        <p className="m-0 text-sm">{keepLine}</p>
        <p className="m-0 text-sm text-fg-muted">{NO_REFUND_LINE}</p>
        <FormAlert message={state && !state.ok ? state.formError : undefined} />
        <div className="flex flex-wrap gap-3">
          <SubmitButton pendingLabel="Cancelling…" className="w-auto px-5">
            Yes, cancel my plan
          </SubmitButton>
          <Button
            type="button"
            variant="outline"
            className="h-11 rounded-lg px-4"
            onClick={() => setAsking(false)}
          >
            Keep my plan
          </Button>
        </div>
      </div>
    </form>
  );
}

/** Slice 11.16: takes a pending cancel back, so the plan renews as before. */
export function UndoCancelForm() {
  return (
    <OneButtonForm
      action={undoCancelAction}
      label="Undo cancel"
      pendingLabel="Undoing…"
      ariaLabel="Undo cancelling the plan"
    />
  );
}

export function BuyLiraPackForm({ price }: { price: string }) {
  return (
    <OneButtonForm
      action={buyLiraPackAction}
      label={`Add 1,000 questions for ${price}`}
      pendingLabel="Making the invoice…"
      ariaLabel="Buy Lira questions"
    />
  );
}

export function PayInvoiceForm({ invoiceId, label }: { invoiceId: string; label: string }) {
  const [state, action] = useActionState<CompanyFormState, FormData>(payInvoiceAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label={label}
      className="flex flex-col gap-2"
    >
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      <SubmitButton pendingLabel="Opening the payment page…" className="w-auto px-5">
        {label}
      </SubmitButton>
    </form>
  );
}
