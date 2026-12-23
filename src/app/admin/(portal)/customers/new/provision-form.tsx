"use client";

import { useActionState, useState } from "react";

import { Field, SelectField, SubmitButton } from "@/components/form";
import {
  defaultProvisionModules,
  PLATFORM_MODULES,
  provisionModulesProblem,
} from "@/lib/admin/modules";
import { PLAN_NAMES } from "@/lib/admin/labels";
import { keepForm } from "@/lib/keep-form";
import { PLAN_CODES } from "@/lib/subscriptions/plans";
import { provisionCompanyAction } from "@/server/admin/company-actions";

const MODULES = PLATFORM_MODULES.filter((m) => m.id !== "lira");

/**
 * Slice AP.3: a new company, its owner's invite (they choose their own password), the trial or a
 * plan, the modules it starts with and the test-account label.
 */
export function ProvisionForm() {
  const [state, action] = useActionState(provisionCompanyAction, null);
  const [type, setType] = useState<"workforce" | "services">("workforce");
  const [modules, setModules] = useState<string[]>(defaultProvisionModules("workforce"));
  const [plan, setPlan] = useState("");
  const problem = provisionModulesProblem(modules);

  return (
    <form
      action={action}
      onReset={keepForm(state)}
      className="flex flex-col gap-5"
      noValidate
      data-testid="admin-provision"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Company name" name="name" required maxLength={200} autoComplete="off" />
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          What the business does
          <select
            data-kept
            name="businessType"
            value={type}
            onChange={(e) => {
              const next = e.target.value === "services" ? "services" : "workforce";
              setType(next);
              setModules(defaultProvisionModules(next));
            }}
            className="h-11 rounded-lg border border-line bg-background px-3 text-[15px] font-normal"
          >
            <option value="workforce">Runs staff on shifts</option>
            <option value="services">Delivers services or projects</option>
          </select>
        </label>
        <Field
          label="Owner's full name"
          name="ownerName"
          required
          maxLength={120}
          autoComplete="off"
        />
        <Field
          label="Owner's email"
          name="ownerEmail"
          type="email"
          inputMode="email"
          required
          autoComplete="off"
          hint="They get an invite and choose their own password. Nobody else sets it."
        />
      </div>

      <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
        <legend className="mb-2 text-sm font-medium">Trial or plan</legend>
        <div className="grid gap-4 sm:grid-cols-4">
          <Field
            label="Trial, days"
            name="trialDays"
            type="number"
            min={1}
            max={90}
            defaultValue={30}
            hint="1 to 90. 30 is the usual trial."
          />
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Plan after the trial
            <select
              data-kept
              name="plan"
              value={plan}
              onChange={(e) => setPlan(e.target.value)}
              className="h-11 rounded-lg border border-line bg-background px-3 text-[15px] font-normal"
            >
              <option value="">The owner chooses</option>
              {PLAN_CODES.map((p) => (
                <option key={p} value={p}>
                  {PLAN_NAMES[p] ?? p}
                </option>
              ))}
            </select>
          </label>
          {plan ? (
            <>
              <SelectField
                label="Billing"
                name="cycle"
                options={[
                  { value: "monthly", label: "Monthly" },
                  { value: "annual", label: "Annual" },
                ]}
              />
              <Field
                label="Committed workers"
                name="committedWorkers"
                type="number"
                min={0}
                hint="Annual plans with workers only."
              />
            </>
          ) : null}
        </div>
      </fieldset>

      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-2 text-sm font-medium">Modules it starts with</legend>
        <ul className="m-0 grid list-none grid-cols-2 gap-2 p-0 sm:grid-cols-4">
          {MODULES.map((m) => (
            <li key={m.id}>
              <label className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm">
                <input
                  data-kept
                  type="checkbox"
                  name="modules"
                  value={m.id}
                  checked={modules.includes(m.id)}
                  onChange={(e) =>
                    setModules((current) =>
                      e.target.checked ? [...current, m.id] : current.filter((x) => x !== m.id),
                    )
                  }
                  className="size-[18px] accent-foreground"
                />
                {m.name}
              </label>
            </li>
          ))}
        </ul>
        <p className="m-0 text-xs text-fg-muted">
          The owner can change Shifts, People and Payroll later. Lira starts off: the owner turns it
          on.
        </p>
        {problem ? (
          <p role="alert" className="m-0 text-sm font-medium">
            {problem}
          </p>
        ) : null}
      </fieldset>

      <label className="flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" name="test" className="size-[18px] accent-foreground" />
        Test account (left out of the overview&apos;s figures and revenue)
      </label>

      {state && !state.ok ? (
        <p
          role="status"
          className="m-0 rounded-lg border border-foreground bg-surface px-3 py-2 text-sm"
        >
          {state.message}
        </p>
      ) : null}
      <SubmitButton
        pendingLabel="Setting up…"
        className="w-auto self-start px-5"
        disabled={problem !== null}
      >
        Set up the company
      </SubmitButton>
    </form>
  );
}
