"use client";

import { useSay } from "@/components/words";
import { useActionState, useState } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import { AttendanceEffect } from "@/components/pay-rule-effect";
import { LATE_GRACE, NO_SHOW_AFTER, type AttendanceSettings } from "@/lib/attendance";
import { keepForm, useFormKey } from "@/lib/keep-form";
import { saveAttendanceStep, type AttendanceFormState } from "@/server/identity/attendance-actions";

import { fieldValue } from "./form-footer";

/**
 * Settings -> Company -> Attendance (slice 3.1): late grace and no-show time, in minutes. Two
 * presses (slice 11.12, Phase 11 R17): the first shows what the minutes would have done to the
 * last released payroll period, the second saves. Editing a field after the preview asks for a
 * fresh one.
 */
export function AttendanceForm({ settings }: { settings: AttendanceSettings }) {
  const say = useSay();
  const [state, action] = useActionState<AttendanceFormState, FormData>(saveAttendanceStep, null);
  const [editedAfter, setEditedAfter] = useState<AttendanceFormState>(null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const effect = state?.ok ? state.effect : undefined;
  const confirming = effect !== undefined && editedAfter !== state;
  const defaults = {
    lateGraceMinutes: fieldValue(state, "lateGraceMinutes", settings.lateGraceMinutes),
    noShowAfterMinutes: fieldValue(state, "noShowAfterMinutes", settings.noShowAfterMinutes),
  };
  const typed = state?.values;
  const shown = {
    lateGraceMinutes: typed?.lateGraceMinutes ?? defaults.lateGraceMinutes,
    noShowAfterMinutes: typed?.noShowAfterMinutes ?? defaults.noShowAfterMinutes,
  };

  const formKey = useFormKey(state, JSON.stringify(state?.ok && state.effect ? shown : defaults));
  return (
    <form
      key={formKey}
      action={action}
      onReset={keepForm(state)}
      noValidate
      className="flex flex-col gap-6"
      onChange={() => setEditedAfter(state)}
    >
      <input type="hidden" name="intent" value={confirming ? "save" : "preview"} />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))] gap-4">
        <Field
          label="Late after (minutes)"
          name="lateGraceMinutes"
          type="number"
          inputMode="numeric"
          min={LATE_GRACE.min}
          max={LATE_GRACE.max}
          required
          hint={`A clock-in this many minutes after the shift starts still counts as on time. ${LATE_GRACE.min} to ${LATE_GRACE.max}.`}
          defaultValue={shown.lateGraceMinutes}
          error={errors?.lateGraceMinutes}
        />
        <Field
          label="No-show after (minutes)"
          name="noShowAfterMinutes"
          type="number"
          inputMode="numeric"
          min={NO_SHOW_AFTER.min}
          max={NO_SHOW_AFTER.max}
          required
          hint={say`With no clock-in by then, the {worker} shows as a no-show on the live board. ${NO_SHOW_AFTER.min} to ${NO_SHOW_AFTER.max}.`}
          defaultValue={shown.noShowAfterMinutes}
          error={errors?.noShowAfterMinutes}
        />
      </div>
      {confirming && effect ? <AttendanceEffect view={effect} /> : null}
      <div className="flex flex-col gap-4">
        <FormAlert message={state && !state.ok ? state.formError : undefined} />
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton pendingLabel="Working it out…" className="w-auto px-5">
            {confirming ? "Save changes" : "Preview the effect"}
          </SubmitButton>
          <p role="status" className="m-0 text-sm text-fg-muted">
            {state?.ok && !state.effect ? state.message : null}
          </p>
        </div>
      </div>
    </form>
  );
}
