"use client";

import { useSay } from "@/components/words";
import { useActionState } from "react";

import { Field } from "@/components/form";
import { PLANS } from "@/lib/company";
import { keepForm, useFormKey } from "@/lib/keep-form";
import { cn } from "@/lib/utils";
import { savePlan } from "@/server/identity/company-actions";

import { CompanyFormFooter, fieldValue, type CompanyFormMode } from "./form-footer";

/**
 * Plan step: records which parts the company expects to use and its expected headcount, to set
 * the company up. It isn't the subscription: the trial and the paid plan live on Settings >
 * Subscription (slice 9.4), where prices are shown.
 */
export function PlanForm({
  mode,
  plan,
  expectedWorkers,
  backHref,
}: {
  mode: CompanyFormMode;
  plan: string;
  expectedWorkers: number | null;
  backHref?: string;
}) {
  const say = useSay();
  const [state, action] = useActionState(savePlan, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const defaults = {
    plan: fieldValue(state, "plan", plan === "trial" ? "ops_suite" : plan),
    expectedWorkers: fieldValue(state, "expectedWorkers", expectedWorkers),
  };

  const formKey = useFormKey(state, JSON.stringify(defaults));
  return (
    <form
      key={formKey}
      action={action}
      onReset={keepForm(state)}
      noValidate
      className="flex flex-col gap-6"
    >
      <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
        <legend className="mb-3 text-[13px] font-medium">Plan</legend>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {PLANS.map((option) => (
            <label
              key={option.id}
              className={cn(
                "flex cursor-pointer flex-col gap-1.5 rounded-xl border border-line bg-background p-4 text-foreground",
                "has-checked:border-foreground has-checked:bg-foreground has-checked:text-background",
                "has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-signal",
              )}
            >
              <input
                type="radio"
                name="plan"
                value={option.id}
                defaultChecked={defaults.plan === option.id}
                className="sr-only"
              />
              <span className="font-display text-lg font-bold">{option.name}</span>
              <span className="text-[13px] opacity-85">{option.summary}</span>
            </label>
          ))}
        </div>
        {errors?.plan ? <p className="m-0 text-xs font-medium">{errors.plan}</p> : null}
      </fieldset>

      <div className="flex flex-col gap-4 rounded-xl border border-line p-5 sm:flex-row sm:items-end">
        <Field
          label={say("{Workers} you expect each month")}
          name="expectedWorkers"
          type="number"
          inputMode="numeric"
          min={1}
          max={1000000}
          required
          defaultValue={defaults.expectedWorkers}
          error={errors?.expectedWorkers}
          className="sm:w-56"
        />
        <p className="m-0 text-[13px] text-fg-muted sm:flex-1">
          {say(
            "Every company starts with a 30-day trial of everything, up to 50 {workers}. An owner chooses the paid plan on Settings, Your Metalira plan.",
          )}
        </p>
      </div>

      <CompanyFormFooter mode={mode} state={state} backHref={backHref} />
    </form>
  );
}
