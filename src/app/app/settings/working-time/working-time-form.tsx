"use client";

import { useActionState, useState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { keepForm, useFormKey } from "@/lib/keep-form";
import type { WorkRules } from "@/lib/work-rules";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { setWorkRulesAction } from "@/server/workforce/work-rules-actions";

const GRID = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] items-start gap-4";

function Check({
  name,
  label,
  hint,
  defaultChecked,
}: {
  name: string;
  label: string;
  hint: string;
  defaultChecked: boolean;
}) {
  return (
    <label className="flex min-h-11 items-start gap-3 rounded-lg border border-line px-3 py-2.5">
      <input
        type="checkbox"
        name={name}
        defaultChecked={defaultChecked}
        className="mt-0.5 size-4 shrink-0 accent-[var(--signal)]"
      />
      <span className="flex flex-col gap-0.5">
        <span className="text-sm font-medium">{label}</span>
        <span className="text-xs text-fg-muted">{hint}</span>
      </span>
    </label>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
      <legend className="mb-1 p-0 font-display text-base font-bold">{title}</legend>
      {children}
    </fieldset>
  );
}

const hours = (minutes: number | null) => (minutes === null ? "" : String(minutes / 60));
const rate = (bps: number | null) => (bps === null ? "" : String(bps / 10_000));

/** Sets the rules from a chosen day: a new dated version, never a change to an old one. */
export function WorkingTimeForm({
  current,
  tomorrow,
  holidayNowBps,
}: {
  current: WorkRules;
  tomorrow: string;
  /** Today's holiday work: the overtime rate times the holiday pay multiplier. */
  holidayNowBps: number | null;
}) {
  const [holiday, setHoliday] = useState(rate(current.otHolidayBps));
  const typed = Number(holiday);
  const lower =
    holidayNowBps !== null && holiday.trim() !== "" && typed >= 1 && typed * 10_000 < holidayNowBps;
  const [state, action] = useActionState<CompanyFormState, FormData>(setWorkRulesAction, null);
  const error = (name: string) => (state && !state.ok ? state.fieldErrors?.[name] : undefined);
  return (
    <form
      key={useFormKey(state, JSON.stringify(current))}
      action={action}
      onReset={keepForm(state)}
      aria-label="Breaks, rest, shift limits and overtime"
      className="flex flex-col gap-6"
    >
      <Group title="Breaks">
        <div className={GRID}>
          <SelectField
            label="How breaks are recorded"
            name="breakMode"
            defaultValue={current.breakMode}
            options={[
              { value: "off", label: "Not recorded" },
              { value: "record", label: "Clock out and in for breaks" },
              { value: "ask", label: "Ask at clock-out" },
              { value: "auto", label: "Take off automatically" },
            ]}
            hint="Automatic is never the default: confirm with an adviser before using it."
          />
          <Field
            label="Break (minutes)"
            name="breakMinutes"
            inputMode="numeric"
            defaultValue={current.breakMinutes}
            error={error("breakMinutes")}
          />
          <Field
            label="Needed on shifts of (hours) or more"
            name="breakAfterHours"
            inputMode="decimal"
            defaultValue={hours(current.breakAfterMinutes)}
            error={error("breakAfterHours")}
          />
          <SelectField
            label="Clients are billed"
            name="breakBilling"
            defaultValue={current.breakBilling}
            options={[
              { value: "on_site", label: "The time on site, breaks included" },
              { value: "paid", label: "Paid time only, unpaid breaks off" },
            ]}
            hint="Only shifts billed by the hour change."
          />
        </div>
        <Check
          name="breakPaid"
          label="Breaks are paid"
          hint="Breaks are still recorded, but nothing comes off hours."
          defaultChecked={current.breakPaid}
        />
      </Group>

      <Group title="Rest and shift limits">
        <Check
          name="warnRestDay"
          label="Warn when someone gets no 24 hours off in 7 days"
          hint="On the rota and on Timesheets."
          defaultChecked={current.warnRestDay}
        />
        <div className={GRID}>
          <Field
            label="Longest day shift (hours, optional)"
            name="capDayHours"
            inputMode="decimal"
            placeholder="8"
            defaultValue={hours(current.capDayMinutes)}
            error={error("capDayHours")}
          />
          <Field
            label="Longest night or security shift (hours, optional)"
            name="capNightHours"
            inputMode="decimal"
            placeholder="12"
            defaultValue={hours(current.capNightMinutes)}
            error={error("capNightHours")}
            hint="Night: starts at 6pm or later, before 5am, or ends the next day."
          />
        </div>
        <Check
          name="blockOverCap"
          label="Refuse rota shifts over the limit"
          hint="Off: you are warned and can still save the shift."
          defaultChecked={current.blockOverCap}
        />
      </Group>

      <Group title="Overtime">
        <div className={GRID}>
          <Field
            label="Overtime after (hours in a day, optional)"
            name="otAfterHours"
            inputMode="decimal"
            placeholder="After the rota shift"
            defaultValue={hours(current.otAfterMinutes)}
            error={error("otAfterHours")}
          />
          <Field
            label="Rate on working days (times normal, optional)"
            name="otWeekday"
            inputMode="decimal"
            placeholder="As Payroll rules"
            defaultValue={rate(current.otWeekdayBps)}
            error={error("otWeekday")}
          />
          <Field
            label="Rate on rest days (times normal, optional)"
            name="otRestDay"
            inputMode="decimal"
            placeholder="Same as working days"
            defaultValue={rate(current.otRestDayBps)}
            error={error("otRestDay")}
          />
          <Field
            label="Rate on public holidays (times normal, optional)"
            name="otHoliday"
            inputMode="decimal"
            placeholder="As holiday pay"
            defaultValue={rate(current.otHolidayBps)}
            onChange={(event) => setHoliday(event.currentTarget.value)}
            error={error("otHoliday")}
          />
        </div>
        {lower ? (
          <p role="alert" className="m-0 rounded-lg border border-line px-3 py-2 text-sm">
            This pays less for holiday work than today: {holidayNowBps! / 10_000} times normal
            (overtime rate times holiday pay).
          </p>
        ) : null}
        <p className="m-0 text-[13px] text-fg-muted">
          Empty fields keep today&apos;s rule: overtime is time past the end of the rota shift, at
          the rate in Payroll rules. No Nigerian law sets an overtime rate; put what your contracts
          say. Common practice is 1.25 to 1.5 on working days and 1.5 to 2.0 on rest days and public
          holidays. Confirm with an adviser.
        </p>
      </Group>

      <Field
        label="Applies from"
        name="effectiveFrom"
        type="date"
        min={tomorrow}
        defaultValue={tomorrow}
        error={error("effectiveFrom")}
        hint="From tomorrow at the earliest. Days already worked never change."
      />
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      <p role="status" className="m-0 text-sm text-fg-muted">
        {state?.ok ? state.message : null}
      </p>
      <SubmitButton pendingLabel="Saving…" className="sm:w-auto sm:self-start sm:px-5">
        Save rules
      </SubmitButton>
    </form>
  );
}
