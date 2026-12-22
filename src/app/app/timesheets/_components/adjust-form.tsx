"use client";

import { startTransition, useActionState, useState } from "react";

import { FormAlert, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { addDays, formatDate } from "@/lib/dates";
import { timeIn } from "@/lib/roster";
import { timeOfDayMinutes } from "@/lib/timesheets/adjust";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { addTimesheetCorrectionAction } from "@/server/workforce/timesheet-actions";
import type { ReviewDay } from "@/server/workforce/timesheet-review-data";

import { TimeField } from "./time-field";

const KIND_OPTIONS = [
  { value: "set_clock_times", label: "Set clock-in and clock-out" },
  { value: "set_clock_out", label: "Set the clock-out time" },
  { value: "set_clock_in", label: "Set the clock-in time" },
  { value: "set_minutes", label: "Set the minutes worked" },
  { value: "void_punch", label: "Set a clock-in or clock-out aside" },
] as const;

const INPUT =
  "h-11 rounded-lg border border-line bg-background px-3 text-[15px] font-normal tabular-nums";

function defaultKind(day: ReviewDay): string {
  if (day.exceptions.includes("no_show") || !day.inPunch) return "set_clock_times";
  if (day.exceptions.includes("no_clock_out")) return "set_clock_out";
  return "set_minutes";
}

/**
 * "Adjust hours" for one day (slices 4.3 and TS.1): the first submit previews the minutes now
 * and after (nothing saved), the second saves the correction and tells the worker. Times are
 * 24-hour times of day on the day's own date and the company's clock: both together for a
 * no-show, or one of them (the clock-out on the next day for a night shift). A clock-out at or
 * before the clock-in is refused, here and in the database.
 */
export function AdjustForm({ day, zone }: { day: ReviewDay; zone: string }) {
  const [state, action, pending] = useActionState<CompanyFormState, FormData>(
    addTimesheetCorrectionAction,
    null,
  );
  const [kind, setKind] = useState<string>(state?.values?.kind ?? defaultKind(day));
  const [clockIn, setClockIn] = useState(
    state?.values?.clockIn ?? (day.startsAt ? timeIn(day.startsAt, zone) : ""),
  );
  const [clockOut, setClockOut] = useState(
    state?.values?.clockOut ?? (day.endsAt ? timeIn(day.endsAt, zone) : ""),
  );
  const [outDay, setOutDay] = useState(state?.values?.outDay ?? "same");
  // The preview a change in the form makes stale (the next answer clears it).
  const [staleFor, setStaleFor] = useState<CompanyFormState>(null);
  const dirty = staleFor !== null && staleFor === state;
  const ready = !dirty && state?.ok === true && state.values?.confirm === "ready";
  const saved = state?.ok === true && !state.values;
  const punches = [
    day.inPunch
      ? { value: day.inPunch.id, label: `Clock-in at ${timeIn(day.inPunch.recordedAt, zone)}` }
      : null,
    day.outPunch
      ? { value: day.outPunch.id, label: `Clock-out at ${timeIn(day.outPunch.recordedAt, zone)}` }
      : null,
  ].filter((p): p is { value: string; label: string } => p !== null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const inMin = timeOfDayMinutes(clockIn);
  const outMin = timeOfDayMinutes(clockOut);
  const nextDay = addDays(day.workDate, 1);
  const bothHint =
    inMin !== null && outMin !== null
      ? outMin === inMin
        ? "The clock-out must be after the clock-in"
        : outMin < inMin
          ? `Clock-out on ${formatDate(nextDay)} (night shift)`
          : `Clock-out on ${formatDate(day.workDate)}`
      : undefined;

  return (
    <form
      // Submitted by hand, not through `action`: React resets a form after its action, and a reset
      // puts the controlled selects back to their first option on screen while their state keeps
      // the choice, so the next submit would send the wrong kind (e2e, TS.1).
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        startTransition(() => action(formData));
      }}
      onChange={() => setStaleFor(state)}
      className="flex flex-col gap-3 rounded-xl border border-line p-3"
      aria-label="Adjust hours"
    >
      <input type="hidden" name="lineId" value={day.id} />
      <input type="hidden" name="confirm" value={ready ? "1" : ""} />
      <SelectField
        label="What to correct"
        name="kind"
        value={kind}
        onChange={(e) => setKind(e.target.value)}
        options={KIND_OPTIONS}
        error={errors?.kind}
      />
      {kind === "set_clock_times" ? (
        <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2">
          <TimeField
            name="clockIn"
            label="Clock-in (24-hour)"
            value={clockIn}
            onChange={setClockIn}
            hint={`On ${formatDate(day.workDate)}`}
            error={errors?.clockIn}
          />
          <TimeField
            name="clockOut"
            label="Clock-out (24-hour)"
            value={clockOut}
            onChange={setClockOut}
            hint={bothHint}
            error={errors?.clockOut}
          />
        </div>
      ) : null}
      {kind === "set_clock_in" ? (
        <TimeField
          name="clockIn"
          label="Clock-in (24-hour)"
          value={clockIn}
          onChange={setClockIn}
          hint={`On ${formatDate(day.workDate)}, the company's clock`}
          error={errors?.clockIn}
        />
      ) : null}
      {kind === "set_clock_out" ? (
        <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2">
          <TimeField
            name="clockOut"
            label="Clock-out (24-hour)"
            value={clockOut}
            onChange={setClockOut}
            error={errors?.clockOut}
          />
          <SelectField
            label="Day"
            name="outDay"
            value={outDay}
            onChange={(e) => setOutDay(e.target.value)}
            options={[
              { value: "same", label: `On ${formatDate(day.workDate)}` },
              { value: "next", label: `Next day, ${formatDate(nextDay)}` },
            ]}
            error={errors?.outDay}
          />
        </div>
      ) : null}
      {kind === "set_minutes" ? (
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1.5 text-[13px] font-medium">
            Minutes worked
            <input
              name="minutes"
              type="number"
              min={0}
              max={1440}
              required
              defaultValue={state?.values?.minutes ?? String(day.workedMinutes)}
              className={INPUT}
            />
          </label>
          <label className="flex flex-col gap-1.5 text-[13px] font-medium">
            Overtime minutes
            <input
              name="otMinutes"
              type="number"
              min={0}
              max={1440}
              defaultValue={state?.values?.otMinutes ?? String(day.otMinutes)}
              className={INPUT}
            />
          </label>
        </div>
      ) : null}
      {kind === "void_punch" ? (
        <SelectField
          label="Clock-in or clock-out to set aside"
          name="punchId"
          defaultValue={state?.values?.punchId ?? ""}
          options={punches}
          placeholder={
            punches.length === 0 ? "No clock-ins on this day" : "Choose a clock-in or clock-out"
          }
          error={errors?.punchId}
        />
      ) : null}
      <label className="flex flex-col gap-1.5 text-[13px] font-medium">
        Reason
        <textarea
          name="reason"
          required
          maxLength={500}
          rows={2}
          defaultValue={state?.values?.reason ?? ""}
          className="rounded-lg border border-line bg-background px-3 py-2 text-[15px] font-normal"
        />
      </label>
      {state && !state.ok ? <FormAlert message={state.formError} /> : null}
      {ready ? (
        <p className="m-0 rounded-lg bg-surface px-3 py-2 text-sm" data-testid="correction-preview">
          {state.message}
        </p>
      ) : null}
      {saved ? (
        <p className="m-0 text-sm font-medium" role="status" data-testid="correction-saved">
          {state.message}
        </p>
      ) : null}
      <Button type="submit" className="h-11 rounded-lg" disabled={pending}>
        {pending ? "Checking…" : ready ? "Save correction" : "Check the new hours"}
      </Button>
    </form>
  );
}
