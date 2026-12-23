"use client";

import { useActionState, useState, useSyncExternalStore } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { NIGERIAN_STATES } from "@/lib/company";
import { keepForm, useFormKey } from "@/lib/keep-form";
import type { Sections } from "@/lib/modules";
import {
  CLIENT_ANSWERS,
  SETUP_INDUSTRIES,
  STAFF_BANDS,
  clientFacts,
  describeSetupPlan,
  isClientAnswer,
  isSetupIndustry,
  isStaffBand,
  planSetup,
  wantedButLocked,
  type SetupIndustry,
  type StaffBand,
} from "@/lib/setup/answers";
import { cn } from "@/lib/utils";
import { saveSetupAnswers } from "@/server/setup/actions";

import { fieldValue } from "../../_company/form-footer";

const noopSubscribe = () => () => {};

/** False on the server and while React hydrates, true once the page is interactive. */
function useHydrated(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
}

const STATE_OPTIONS = NIGERIAN_STATES.map((s) => ({ value: s, label: s }));

const CARD = cn(
  "flex cursor-pointer flex-col gap-1 rounded-xl border border-line bg-background p-4 text-foreground",
  "has-checked:border-foreground has-checked:bg-foreground has-checked:text-background",
  "has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-signal",
);

const PILL = cn(
  "flex h-11 min-w-20 cursor-pointer items-center justify-center rounded-lg border border-line bg-background px-4 text-[15px] font-medium text-foreground",
  "has-checked:border-foreground has-checked:bg-foreground has-checked:text-background",
  "has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-signal",
);

function YesNo({
  legend,
  hint,
  name,
  value,
  onChange,
  error,
}: {
  legend: string;
  hint: string;
  name: string;
  value: string;
  onChange: (value: "yes" | "no") => void;
  error?: string;
}) {
  return (
    <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
      <legend className="mb-2 type-h3">{legend}</legend>
      <div className="flex gap-3">
        {(["yes", "no"] as const).map((option) => (
          <label key={option} className={PILL}>
            <input
              data-kept
              type="radio"
              name={name}
              value={option}
              defaultChecked={value === option}
              onChange={() => onChange(option)}
              className="sr-only"
            />
            {option === "yes" ? "Yes" : "No"}
          </label>
        ))}
      </div>
      <p className="m-0 text-[13px] text-fg-muted">{hint}</p>
      {error ? <p className="m-0 text-xs font-medium">{error}</p> : null}
    </fieldset>
  );
}

/**
 * The first-day screen (slice 11.5): the company's name and head office state, then four answers.
 * Every answer changes something: the kind of organisation picks the starter kit slice 11.6 offers,
 * the number of staff and payroll switch People, Shifts and Payroll, and whether it works for other
 * organisations (slice 12.1) decides which steps Home's checklist offers and, when it doesn't,
 * switches Clients and billing, and Projects, off. A line under the questions says what the answers
 * turn on, and how to turn on what they leave off. The word "client" is kept off this screen.
 */
export function StartForm({
  company,
  suggested,
  locked,
  sections,
}: {
  company: { name: string; headOfficeState: string | null };
  /** Answers to pre-select for a company that was part way through the old wizard. */
  suggested: { industry: SetupIndustry | null; staffBand: StaffBand | null };
  /** Modules Metalira support removed: they stay off whatever is answered. */
  locked: readonly string[];
  /** Clients and billing, and Projects, as they stand: an answer never switches one on. */
  sections: Sections;
}) {
  const [state, action] = useActionState(saveSetupAnswers, null);
  const hydrated = useHydrated();
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const defaults = {
    companyName: fieldValue(state, "companyName", company.name),
    headOfficeState: fieldValue(state, "headOfficeState", company.headOfficeState),
    industry: fieldValue(state, "industry", suggested.industry),
    staffBand: fieldValue(state, "staffBand", suggested.staffBand),
    clients: fieldValue(state, "clients", null),
    runsPayroll: fieldValue(state, "runsPayroll", null),
  };

  const formKey = useFormKey(state, JSON.stringify(defaults));
  return (
    <form
      key={formKey}
      action={action}
      onReset={keepForm(state)}
      noValidate
      data-testid="start-form"
      data-ready={hydrated ? "true" : "false"}
      className="flex max-w-[680px] flex-col gap-8"
    >
      <StartFields defaults={defaults} errors={errors} locked={locked} sections={sections} />
      <div className="flex flex-col gap-4">
        <FormAlert message={state && !state.ok ? state.formError : undefined} />
        <div className="border-t border-line pt-4">
          <SubmitButton pendingLabel="Setting up…" className="w-full sm:w-auto sm:px-6">
            Continue
          </SubmitButton>
        </div>
      </div>
    </form>
  );
}

function StartFields({
  defaults,
  errors,
  locked,
  sections,
}: {
  defaults: Record<
    "companyName" | "headOfficeState" | "industry" | "staffBand" | "clients" | "runsPayroll",
    string
  >;
  errors: Partial<Record<string, string>> | undefined;
  locked: readonly string[];
  sections: Sections;
}) {
  const [industry, setIndustry] = useState(defaults.industry);
  const [staffBand, setStaffBand] = useState(defaults.staffBand);
  const [runsPayroll, setRunsPayroll] = useState(defaults.runsPayroll);
  const [clients, setClients] = useState(defaults.clients);

  const answers =
    isSetupIndustry(industry) &&
    isStaffBand(staffBand) &&
    isClientAnswer(clients) &&
    runsPayroll !== ""
      ? {
          industry,
          staffBand,
          runsPayroll: runsPayroll === "yes",
          hasClients: clientFacts(clients).hasClients,
        }
      : null;
  const summary = answers
    ? describeSetupPlan(
        planSetup(answers, locked, sections),
        locked,
        wantedButLocked(answers, locked),
      )
    : null;

  return (
    <>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))] gap-4">
        <Field
          label="Company name"
          name="companyName"
          autoComplete="organization"
          required
          defaultValue={defaults.companyName}
          error={errors?.companyName}
        />
        <SelectField
          label="Head office state"
          name="headOfficeState"
          placeholder="Choose a state"
          options={STATE_OPTIONS}
          defaultValue={defaults.headOfficeState}
          error={errors?.headOfficeState}
        />
      </div>

      <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
        <legend className="mb-3 type-h3">What kind of organisation are you?</legend>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {SETUP_INDUSTRIES.map((option) => (
            <label key={option.id} className={CARD}>
              <input
                data-kept
                type="radio"
                name="industry"
                value={option.id}
                defaultChecked={defaults.industry === option.id}
                onChange={() => setIndustry(option.id)}
                className="sr-only"
              />
              <span className="text-base font-semibold">{option.label}</span>
              <span className="text-[13px] opacity-85">{option.hint}</span>
            </label>
          ))}
        </div>
        <p className="m-0 text-[13px] text-fg-muted">
          This picks the examples and help you see first. You can change it later in Settings.
        </p>
        {errors?.industry ? <p className="m-0 text-xs font-medium">{errors.industry}</p> : null}
      </fieldset>

      <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
        <legend className="mb-3 type-h3">How many staff do you have?</legend>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {STAFF_BANDS.map((option) => (
            <label key={option.id} className={cn(CARD, "justify-center")}>
              <input
                data-kept
                type="radio"
                name="staffBand"
                value={option.id}
                defaultChecked={defaults.staffBand === option.id}
                onChange={() => setStaffBand(option.id)}
                className="sr-only"
              />
              <span className="text-base font-semibold">{option.label}</span>
            </label>
          ))}
        </div>
        <p className="m-0 text-[13px] text-fg-muted">
          {locked.includes("people") || locked.includes("shifts")
            ? "With staff, People and Shifts (rotas and clock-in) are switched on, unless Metalira support has turned a part off for your company."
            : "With staff, People and Shifts (rotas and clock-in) are switched on."}
        </p>
        {errors?.staffBand ? <p className="m-0 text-xs font-medium">{errors.staffBand}</p> : null}
      </fieldset>

      <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
        <legend className="mb-3 type-h3">Do you do work for other organisations?</legend>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {CLIENT_ANSWERS.map((option) => (
            <label key={option.id} className={CARD}>
              <input
                data-kept
                type="radio"
                name="clients"
                value={option.id}
                defaultChecked={defaults.clients === option.id}
                onChange={() => setClients(option.id)}
                className="sr-only"
              />
              <span className="text-base font-semibold">{option.label}</span>
              <span className="text-[13px] opacity-85">{option.hint}</span>
            </label>
          ))}
        </div>
        <p className="m-0 text-[13px] text-fg-muted">
          For example, you guard their sites, clean their offices or advise them. Choose the first
          answer too if you invoice people for your work. A charity that runs on donations or
          grants, or a shop or factory that sells what it makes, answers no.
        </p>
        {errors?.clients ? <p className="m-0 text-xs font-medium">{errors.clients}</p> : null}
      </fieldset>

      <YesNo
        legend="Do you run payroll here?"
        hint="Yes switches Payroll on. No leaves it off, and you can turn it on in Settings."
        name="runsPayroll"
        value={runsPayroll}
        onChange={setRunsPayroll}
        error={errors?.runsPayroll}
      />

      <p
        role="status"
        data-testid="setup-plan-summary"
        className="m-0 rounded-xl bg-surface px-4 py-3 text-sm text-fg-muted"
      >
        {summary ?? "Answer the questions above to see what gets switched on."}
      </p>
    </>
  );
}
