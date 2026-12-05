"use client";

import { useActionState, useState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { formatDate } from "@/lib/dates";
import {
  LEAVER_CATEGORIES,
  LEAVER_CATEGORY_LABELS,
  OFFBOARDING_ADVISER_NOTE,
  REDUNDANCY_CHECKS,
  daysText,
  noticeEndsOn,
  noticePrefill,
  serviceText,
} from "@/lib/offboarding/presets";
import { endEmploymentAction } from "@/server/people/actions";

const CATEGORY_OPTIONS = LEAVER_CATEGORIES.map((c) => ({
  value: c,
  label: LEAVER_CATEGORY_LABELS[c],
}));

/**
 * Ends employment on the last working day (slice L2.14): why they leave, offboarding preset A's
 * notice from their length of service (HR can change the days with a reason), and when final pay
 * is due. Closes the employee's current site and project assignments on that day. The record
 * stays; nothing is deleted. Lira's `people.end_employment` card runs the same spec.
 */
export function EndEmploymentForm({
  workerId,
  today,
  startDate,
  probationNoticeDays,
}: {
  workerId: string;
  today: string;
  startDate: string;
  /** The company's notice during probation (preset A's first band), from its offboarding policy. */
  probationNoticeDays: number;
}) {
  const [state, action] = useActionState(endEmploymentAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const typed = state && !state.ok ? state.values : undefined;
  const [category, setCategory] = useState(typed?.category ?? "");
  const prefill = noticePrefill(startDate, today, probationNoticeDays);
  const notice =
    prefill.band.fromMonths === 0 ? "notice during probation" : `notice of ${prefill.band.notice}`;
  const ends = noticeEndsOn(today, prefill.days);

  return (
    <form
      key={JSON.stringify(typed ?? null)}
      action={action}
      noValidate
      aria-label="End employment"
      className="flex flex-col gap-4"
    >
      <input type="hidden" name="workerId" value={workerId} />
      <p className="m-0 text-sm">
        {serviceText(prefill.months)} of service: preset A gives {notice}, {daysText(prefill.days)}.
        Given today, it runs to {formatDate(ends)}. A last day before that pays the notice in lieu.
        Final pay is due by the last working day.
      </p>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-4">
        <Field
          label="Last working day"
          name="endDate"
          type="date"
          required
          defaultValue={typed?.endDate ?? ends}
          error={errors?.endDate}
        />
        <SelectField
          label="Why they leave"
          name="category"
          required
          placeholder="Choose a reason"
          options={CATEGORY_OPTIONS}
          defaultValue={typed?.category ?? ""}
          onChange={(e) => setCategory(e.target.value)}
          error={errors?.category}
        />
        <Field
          label="Reason"
          name="reason"
          required
          hint="In your own words. Kept in the audit log. No phone or ID numbers."
          maxLength={500}
          defaultValue={typed?.reason ?? ""}
          error={errors?.reason}
        />
        <Field
          label="Notice days"
          name="noticeDays"
          type="number"
          inputMode="numeric"
          min={0}
          max={260}
          hint={`Optional. Leave blank for preset A's ${daysText(prefill.days)}.`}
          defaultValue={typed?.noticeDays ?? ""}
          error={errors?.noticeDays}
        />
        <Field
          label="Why the notice differs"
          name="noticeReason"
          hint="Needed when you change the notice days."
          maxLength={500}
          defaultValue={typed?.noticeReason ?? ""}
          error={errors?.noticeReason}
        />
      </div>
      {category === "redundancy" ? (
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="mb-1 text-[13px] font-medium">Labour Act s.20</legend>
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm">
            {REDUNDANCY_CHECKS.map((check) => (
              <li key={check}>{check}</li>
            ))}
          </ul>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              name="redundancyConfirmed"
              className="mt-1 size-4"
              aria-invalid={errors?.redundancyConfirmed ? true : undefined}
            />
            <span>I confirm all three.</span>
          </label>
          {errors?.redundancyConfirmed ? (
            <p className="m-0 text-xs font-medium">{errors.redundancyConfirmed}</p>
          ) : null}
        </fieldset>
      ) : null}
      <p className="m-0 text-xs text-fg-muted">{OFFBOARDING_ADVISER_NOTE}</p>
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Saving…" className="w-auto px-5">
          End employment
        </SubmitButton>
        <p role="status" className="m-0 text-sm text-fg-muted">
          {state?.ok ? state.message : null}
        </p>
      </div>
    </form>
  );
}
