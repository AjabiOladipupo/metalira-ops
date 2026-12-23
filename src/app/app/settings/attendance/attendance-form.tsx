"use client";

import { useActionState, useState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import type { AttendanceScope } from "@/lib/attendance-groups";
import { keepForm, useFormKey } from "@/lib/keep-form";
import { setAttendanceAction, type AttendanceFormState } from "@/server/people/attendance-actions";

const OPTIONS = [
  { value: "off", label: "Doesn't clock in" },
  { value: "on", label: "Clocks in" },
] as const;

/**
 * One group's or one person's setting from a date (slice 12.9). The first press checks: it names
 * who changes, who is paid by the day or hour and whose shifts come off the roster first. The
 * second saves, and is offered only when nothing is in the way.
 */
export function AttendanceForm({
  scope,
  target,
  name,
  today,
  lastDay,
  initial,
  canFollow,
}: {
  scope: AttendanceScope;
  target: string;
  /** Who it is for, for the form's name. */
  name: string;
  today: string;
  lastDay: string;
  initial: "on" | "off";
  /** Has a setting now or ahead, so it can be taken away again. */
  canFollow: boolean;
}) {
  const [state, action] = useActionState<AttendanceFormState, FormData>(setAttendanceAction, null);
  const [editedAfter, setEditedAfter] = useState<AttendanceFormState>(null);
  const preview = state?.ok && editedAfter !== state ? state.preview : undefined;
  const confirming = preview !== undefined && !state?.blocked;
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const formKey = useFormKey(state, JSON.stringify(state?.values ?? null));
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label={`Clocking in: ${name}`}
      className="flex flex-col gap-4"
      onChange={() => setEditedAfter(state)}
    >
      <input type="hidden" name="scope" value={scope} />
      <input type="hidden" name="target" value={target} />
      <input type="hidden" name="intent" value={confirming ? "save" : "preview"} />
      <div
        key={formKey}
        className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] items-start gap-4"
      >
        <SelectField
          label="Clocking in"
          name="attendance"
          options={[
            ...OPTIONS,
            ...(canFollow
              ? [
                  {
                    value: "follow",
                    label: scope === "worker" ? "Follow their group" : "No setting of its own",
                  },
                ]
              : []),
          ]}
          defaultValue={state?.values?.attendance ?? (initial === "on" ? "off" : "on")}
          error={errors?.attendance}
        />
        <Field
          label="From"
          name="effectiveFrom"
          type="date"
          required
          min={today}
          max={lastDay}
          defaultValue={state?.values?.effectiveFrom ?? today}
          error={errors?.effectiveFrom}
        />
      </div>
      {preview ? (
        <div
          data-testid="attendance-preview"
          className="flex flex-col gap-3 rounded-xl border border-foreground bg-surface p-4"
        >
          <p className="m-0 text-sm font-semibold">{preview.summary}</p>
          <dl className="m-0 flex flex-col gap-2 text-sm">
            {preview.changes.map((c) => (
              <div key={c.label} className="flex flex-col gap-0.5">
                <dt className="text-fg-muted">{c.label}</dt>
                <dd className="m-0 break-words">
                  {c.before !== undefined ? (
                    <span className="text-fg-muted">{c.before} → </span>
                  ) : null}
                  {c.after}
                </dd>
              </div>
            ))}
          </dl>
          {preview.mustTick ? (
            // Ticking it confirms the check on screen, so it never goes back to checking.
            <label
              className="flex items-start gap-2.5 text-sm"
              onChange={(e) => e.stopPropagation()}
            >
              <input
                type="checkbox"
                name={preview.mustTick.name}
                required
                className="mt-0.5 size-[18px] shrink-0 accent-foreground"
              />
              <span>{preview.mustTick.label}</span>
            </label>
          ) : null}
        </div>
      ) : null}
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      {state?.ok && state.message ? (
        <p role="status" className="m-0 text-sm font-medium">
          {state.message}
        </p>
      ) : null}
      <SubmitButton pendingLabel="Working…" className="sm:w-auto sm:self-start sm:px-5">
        {confirming ? "Confirm and save" : state?.blocked && preview ? "Check again" : "Check"}
      </SubmitButton>
    </form>
  );
}
