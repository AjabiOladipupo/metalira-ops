"use client";

import { useSay } from "@/components/words";
import Link from "next/link";
import { useActionState, useRef, useState } from "react";

import { BankAccountFields } from "@/components/bank-account-fields";
import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import { NIGERIAN_STATES } from "@/lib/company";
import { addDays, formatDate } from "@/lib/dates";
import { keepForm, useFormKey } from "@/lib/keep-form";
import { maskRsaPin, ninStatus } from "@/lib/mask";
import {
  EMPLOYMENT_TYPE_LABELS,
  PAY_TYPE_LABELS,
  WORKER_CATEGORY_NOTE,
  WORKER_CATEGORY_OPTIONS,
  type PayType,
} from "@/lib/people";
import { createWorkerAction, updateWorkerAction } from "@/server/people/actions";
import { lookupWorkerBankAccountAction } from "@/server/people/bank-change-actions";
import type { Option } from "@/server/people/people-data";

import { fieldValue } from "../../_company/form-footer";
import { PayAmountFields } from "./pay-amount-fields";
import { WorkWeekField } from "./work-week-field";

const EMPLOYMENT_OPTIONS = Object.entries(EMPLOYMENT_TYPE_LABELS).map(([value, label]) => ({
  value,
  label,
}));
const PAY_OPTIONS = Object.entries(PAY_TYPE_LABELS).map(([value, label]) => ({ value, label }));
const STATE_OPTIONS = NIGERIAN_STATES.map((s) => ({ value: s, label: s }));

const GRID = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-4";

/** What the edit form starts from: the saved worker, with personal data as "on file" only. */
export interface WorkerFormValues {
  id: string;
  staffId: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  email: string | null;
  jobTitle: string | null;
  departmentId: string | null;
  lineManager: string;
  employmentType: string;
  category: string | null;
  startDate: string;
  ninOnFile: boolean;
  tin: string | null;
  taxState: string | null;
  pfaName: string | null;
  rsaPinLast4: string | null;
  rsaPinOnFile: boolean;
  nhfOptIn: boolean;
  annualRentDeclared: string | null;
  nextOfKinName: string | null;
  nextOfKinPhone: string | null;
  supervisorClockIn: boolean;
  /** ISO weekdays, or null for the company's week (slice 4.4). */
  usualWorkDays?: number[] | null;
}

function Fieldset({
  id,
  legend,
  note,
  children,
}: {
  /** For a link straight to the part of the form that needs filling in (slice 13.1). */
  id?: string;
  legend: string;
  note?: string;
  children: React.ReactNode;
}) {
  return (
    <fieldset
      id={id}
      className="m-0 flex min-w-0 scroll-mt-24 flex-col gap-4 border-0 border-t border-line p-0 pt-6"
    >
      <legend className="float-left mb-1 w-full type-h3">{legend}</legend>
      {note ? <p className="m-0 text-sm text-fg-muted">{note}</p> : null}
      {children}
    </fieldset>
  );
}

function Checkbox({
  name,
  label,
  hint,
  defaultChecked,
}: {
  name: string;
  label: string;
  hint?: string;
  defaultChecked: boolean;
}) {
  return (
    <label className="flex items-start gap-2.5 text-[15px]">
      <input
        type="checkbox"
        name={name}
        defaultChecked={defaultChecked}
        className="mt-0.5 size-[18px] shrink-0 accent-foreground"
      />
      <span className="flex flex-col gap-0.5">
        {label}
        {hint ? <span className="text-xs text-fg-muted">{hint}</span> : null}
      </span>
    </label>
  );
}

/**
 * Slice 11.11: adding an employee takes the ordinary fields (name, phone, job, pay). The rest
 * (bank, NIN, pension, next of kin) is best given by the employee: after adding, the employee's
 * page offers "Ask for their details", which sends them a link to fill it in on their phone.
 */
function AskLaterNote() {
  return (
    <p
      className="m-0 rounded-xl bg-surface px-4 py-3 text-sm sm:px-5"
      data-testid="ask-details-later"
    >
      You only need the name, phone, job and pay here. After you add them, ask them for their bank
      account, NIN, pension and next of kin: they fill it in on their phone and you check it. A
      second person approves the bank account.
    </p>
  );
}

/**
 * The parts the employee is better placed to give, closed by default when adding (still sent with
 * the form when opened and filled, and open again after a refusal that touches them). When
 * editing they are shown as before.
 */
function Extras({
  collapsed,
  open,
  children,
}: {
  collapsed: boolean;
  open: boolean;
  children: React.ReactNode;
}) {
  if (!collapsed) return <>{children}</>;
  return (
    <details
      className="flex flex-col gap-7 border-t border-line pt-4"
      open={open}
      data-testid="enter-details-now"
    >
      <summary className="min-h-11 cursor-pointer py-2 type-h3">
        Enter bank, tax, pension and next of kin now instead
      </summary>
      <div className="flex flex-col gap-7 pt-2">{children}</div>
    </details>
  );
}

/**
 * Add or edit an employee. Adding takes everything, including the first pay rate and bank
 * details (held for a second approver, slice 1.7). Editing leaves out the staff ID (fixed once saved), bank details (a second person
 * approves changes, slice 1.7) and pay (changed as a new dated version on the profile). Personal
 * data inputs start empty: blank keeps what is on file, and typed values are never sent back to
 * the browser after a refusal.
 */
export function WorkerForm({
  allowances,
  mode,
  options,
  worker,
  today,
  companyWeekLabel,
  canSetPay = false,
}: {
  /** Slice 3.6: named allowances in use, on a new person's first pay. */
  allowances?: readonly { id: string; name: string }[];
  mode: "create" | "update";
  options: {
    departments: Option[];
    lineManagers: Option[];
    /** Where a new person can be put (slice 13.5); left out when editing, which the mapping does. */
    sites?: Option[];
    /** Slice 12.0: false while the company has no client sites or no projects. */
    showProjects?: boolean;
  };
  worker?: WorkerFormValues;
  today: string;
  /** "Mon to Fri": the company's working week (slice 4.4). */
  companyWeekLabel?: string;
  /** Owner or HR (owner decision, 23 Nov 2026): only they see and set pay. */
  canSetPay?: boolean;
}) {
  const say = useSay();
  const [state, action] = useActionState(
    mode === "create" ? createWorkerAction : updateWorkerAction,
    null,
  );
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const typed = state && !state.ok ? state.values : undefined;
  const checked = (name: string, saved: boolean) => (typed ? typed[name] !== undefined : saved);

  const defaults = {
    staffId: fieldValue(state, "staffId", worker?.staffId),
    firstName: fieldValue(state, "firstName", worker?.firstName),
    lastName: fieldValue(state, "lastName", worker?.lastName),
    phone: fieldValue(state, "phone", worker?.phone),
    email: fieldValue(state, "email", worker?.email),
    jobTitle: fieldValue(state, "jobTitle", worker?.jobTitle),
    departmentId: fieldValue(state, "departmentId", worker?.departmentId),
    lineManager: fieldValue(state, "lineManager", worker?.lineManager),
    employmentType: fieldValue(state, "employmentType", worker?.employmentType ?? "permanent"),
    category: fieldValue(state, "category", worker?.category),
    startDate: fieldValue(state, "startDate", worker?.startDate ?? today),
    siteId: fieldValue(state, "siteId", ""),
    payType: fieldValue(state, "payType", ""),
    payEffectiveFrom: fieldValue(state, "payEffectiveFrom", ""),
    bankCode: fieldValue(state, "bankCode", ""),
    nameCheckReason: fieldValue(state, "nameCheckReason", ""),
    tin: fieldValue(state, "tin", worker?.tin),
    taxState: fieldValue(state, "taxState", worker?.taxState),
    pfaName: fieldValue(state, "pfaName", worker?.pfaName),
    nhfOptIn: checked("nhfOptIn", worker?.nhfOptIn ?? false),
    annualRentDeclared: fieldValue(state, "annualRentDeclared", worker?.annualRentDeclared),
    nextOfKinName: fieldValue(state, "nextOfKinName", worker?.nextOfKinName),
    nextOfKinPhone: fieldValue(state, "nextOfKinPhone", worker?.nextOfKinPhone),
    supervisorClockIn: checked("supervisorClockIn", worker?.supervisorClockIn ?? false),
  };

  // The closed part opens again when something typed in it came back, or a field in it has an error.
  const EXTRA_KEYS = [
    "bankCode",
    "tin",
    "taxState",
    "pfaName",
    "annualRentDeclared",
    "nextOfKinName",
    "nextOfKinPhone",
    "nhfOptIn",
  ];
  const EXTRA_ERRORS = [
    "bankAccountNumber",
    "bankCode",
    "nin",
    "tin",
    "rsaPin",
    "pfaName",
    "taxState",
    "annualRentDeclared",
    "nextOfKinName",
    "nextOfKinPhone",
    "nameCheckReason",
  ];
  const openExtras =
    EXTRA_KEYS.some((key) => Boolean(typed?.[key])) ||
    EXTRA_ERRORS.some((key) => Boolean(errors?.[key]));

  const [payType, setPayType] = useState(defaults.payType);
  // A new place starts the next day, or on their start date when that is later (the mapping's own
  // rule, public.save_worker_mapping).
  const [startDate, setStartDate] = useState(defaults.startDate);
  const tomorrow = addDays(today, 1);
  const placedFrom =
    /^\d{4}-\d{2}-\d{2}$/.test(startDate) && startDate > tomorrow ? startDate : tomorrow;
  const formRef = useRef<HTMLFormElement>(null);
  const cancelHref = worker ? `/app/people/${worker.id}` : "/app/people";

  const formKey = useFormKey(state, JSON.stringify(defaults));
  return (
    <form
      ref={formRef}
      key={formKey}
      action={action}
      onReset={keepForm(state)}
      noValidate
      className="flex flex-col gap-7"
      aria-label={mode === "create" ? say("Add {employee}") : say("Edit {employee}")}
    >
      {worker ? <input type="hidden" name="workerId" value={worker.id} /> : null}

      <Fieldset legend="Identity and contact">
        <div className={GRID}>
          {mode === "create" ? (
            <Field
              label="Staff ID"
              name="staffId"
              hint="Leave blank to use the next ID in your pattern, like EMP-0001."
              maxLength={64}
              defaultValue={defaults.staffId}
              error={errors?.staffId}
            />
          ) : null}
          <Field
            label="First name"
            name="firstName"
            autoComplete="off"
            required
            defaultValue={defaults.firstName}
            error={errors?.firstName}
          />
          <Field
            label="Last name"
            name="lastName"
            autoComplete="off"
            required
            defaultValue={defaults.lastName}
            error={errors?.lastName}
          />
          <Field
            label="Phone"
            name="phone"
            type="tel"
            inputMode="tel"
            placeholder="0803 123 4567"
            defaultValue={defaults.phone}
            error={errors?.phone}
          />
          <Field
            label="Email"
            name="email"
            type="email"
            hint="Optional. Used for invites and notices."
            defaultValue={defaults.email}
            error={errors?.email}
          />
        </div>
        <Checkbox
          name="supervisorClockIn"
          label={say("Supervisor clocks this {employee} in")}
          hint={say(
            "For {employees} who share a phone. Set automatically when another {employee} already has this number.",
          )}
          defaultChecked={defaults.supervisorClockIn}
        />
      </Fieldset>

      <Fieldset id="job" legend="Job">
        <div className={GRID}>
          <Field
            label="Job title"
            name="jobTitle"
            placeholder="Security guard"
            defaultValue={defaults.jobTitle}
            error={errors?.jobTitle}
          />
          <SelectField
            label="Department"
            name="departmentId"
            placeholder="No department yet"
            options={options.departments}
            defaultValue={defaults.departmentId}
            error={errors?.departmentId}
          />
          <SelectField
            label="Line manager"
            name="lineManager"
            placeholder="No line manager yet"
            options={options.lineManagers}
            defaultValue={defaults.lineManager}
            error={errors?.lineManager}
          />
          <SelectField
            label="Employment type"
            name="employmentType"
            options={EMPLOYMENT_OPTIONS}
            defaultValue={defaults.employmentType}
            error={errors?.employmentType}
          />
          <SelectField
            label="Category (optional)"
            name="category"
            placeholder="No category"
            options={WORKER_CATEGORY_OPTIONS}
            hint={WORKER_CATEGORY_NOTE}
            defaultValue={defaults.category}
            error={errors?.category}
          />
          <Field
            label="Start date"
            name="startDate"
            type="date"
            required
            defaultValue={defaults.startDate}
            onChange={(event) => setStartDate(event.currentTarget.value)}
            error={errors?.startDate}
          />
          {mode === "create" && options.sites ? (
            <SelectField
              label={say("{Site}")}
              name="siteId"
              placeholder={say("No {site} yet")}
              options={options.sites}
              hint={
                options.sites.length === 0
                  ? options.showProjects
                    ? say("No {sites} yet. Add one first, or put them at {a site} later.")
                    : say("No {sites} yet. Add your {branch} in Settings, {Offices}.")
                  : `${say`Where they work. They are at the {site} from ${formatDate(placedFrom)}: the day after you add them, or their start date if later.`}${
                      options.showProjects ? " Choose their projects on People afterwards." : ""
                    }`
              }
              defaultValue={defaults.siteId}
              error={errors?.siteId}
            />
          ) : null}
        </div>
        {mode === "update" && worker ? (
          <WorkWeekField
            saved={worker.usualWorkDays ?? null}
            companyLabel={companyWeekLabel ?? "Mon to Fri"}
            error={errors?.usualWorkDays}
          />
        ) : null}
      </Fieldset>

      {mode === "create" && canSetPay ? (
        <Fieldset
          legend="Pay"
          note={say(
            "Amounts in naira. Leave the pay type blank to add pay later; payroll skips {employees} without pay details.",
          )}
        >
          <div className={GRID}>
            <SelectField
              label="Pay type"
              name="payType"
              placeholder="Add pay later"
              options={PAY_OPTIONS}
              value={payType}
              onChange={(event) => setPayType(event.currentTarget.value)}
              error={errors?.payType}
            />
            {payType ? (
              <Field
                label="Pay starts on"
                name="payEffectiveFrom"
                type="date"
                hint="Defaults to the start date."
                defaultValue={defaults.payEffectiveFrom}
                error={errors?.payEffectiveFrom}
              />
            ) : null}
          </div>
          {payType ? (
            <PayAmountFields
              payType={payType as PayType}
              defaults={typed ?? {}}
              errors={errors}
              allowances={allowances}
            />
          ) : null}
        </Fieldset>
      ) : null}

      {mode === "create" ? <AskLaterNote /> : null}

      <Extras collapsed={mode === "create"} open={openExtras}>
        {mode === "create" ? (
          <Fieldset
            legend="Bank details"
            note="Choose the bank and enter the account number, and the bank gives the account name. Or leave them blank and add them later. Someone other than you approves them, and payouts use them 72 hours after approval."
          >
            <BankAccountFields
              lookup={(input) => {
                const form = formRef.current ? new FormData(formRef.current) : null;
                const text = (key: string) => {
                  const value = form?.get(key);
                  return typeof value === "string" ? value : "";
                };
                return lookupWorkerBankAccountAction({
                  ...input,
                  firstName: text("firstName"),
                  lastName: text("lastName"),
                });
              }}
              defaultBankCode={defaults.bankCode}
              defaultReason={defaults.nameCheckReason}
              errors={errors}
              whose={say("the {employee}'s")}
            />
          </Fieldset>
        ) : (
          <Fieldset
            legend="Bank details"
            note={say(
              "Bank details change through a request on the {employee|adj} page, which a second person approves. They can't be edited here.",
            )}
          >
            {null}
          </Fieldset>
        )}

        <Fieldset id="tax" legend="Tax and pension">
          <div className={GRID}>
            <Field
              label="NIN"
              name="nin"
              inputMode="numeric"
              autoComplete="off"
              placeholder="11 digits"
              maxLength={15}
              hint={
                worker
                  ? `${ninStatus(worker.ninOnFile)}. ${worker.ninOnFile ? "Leave blank to keep it." : "11 digits."}`
                  : "Optional. 11 digits."
              }
              error={errors?.nin}
            />
            <Field label="TIN" name="tin" defaultValue={defaults.tin} error={errors?.tin} />
            <SelectField
              label="Tax state"
              name="taxState"
              placeholder="Not set"
              options={STATE_OPTIONS}
              defaultValue={defaults.taxState}
              error={errors?.taxState}
            />
            <Field
              label="Pension fund (PFA)"
              name="pfaName"
              defaultValue={defaults.pfaName}
              error={errors?.pfaName}
            />
            <Field
              label="RSA PIN"
              name="rsaPin"
              autoComplete="off"
              placeholder="PEN100012344421"
              maxLength={40}
              hint={
                worker?.rsaPinOnFile
                  ? `On file (${maskRsaPin(worker.rsaPinLast4) || "saved"}). Leave blank to keep it.`
                  : "Optional."
              }
              error={errors?.rsaPin}
            />
            <Field
              label="Annual rent declared"
              name="annualRentDeclared"
              inputMode="decimal"
              placeholder="0.00"
              hint="In naira, for rent relief. If you change it, you won't be able to approve or release a payroll run that is still open."
              defaultValue={defaults.annualRentDeclared}
              error={errors?.annualRentDeclared}
            />
          </div>
          <Checkbox
            name="nhfOptIn"
            label="Contributes to the National Housing Fund"
            defaultChecked={defaults.nhfOptIn}
          />
        </Fieldset>

        <Fieldset legend="Next of kin">
          <div className={GRID}>
            <Field
              label="Next of kin name"
              name="nextOfKinName"
              defaultValue={defaults.nextOfKinName}
              error={errors?.nextOfKinName}
            />
            <Field
              label="Next of kin phone"
              name="nextOfKinPhone"
              type="tel"
              inputMode="tel"
              defaultValue={defaults.nextOfKinPhone}
              error={errors?.nextOfKinPhone}
            />
          </div>
        </Fieldset>
      </Extras>

      <div className="flex flex-col gap-4 border-t border-line pt-5">
        <FormAlert message={state && !state.ok ? state.formError : undefined} />
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton pendingLabel="Saving…" className="w-auto px-5">
            {mode === "create" ? say("Add {employee}") : "Save changes"}
          </SubmitButton>
          <Button asChild variant="outline" className="h-11 rounded-lg px-4">
            <Link href={cancelHref}>Cancel</Link>
          </Button>
        </div>
      </div>
    </form>
  );
}
