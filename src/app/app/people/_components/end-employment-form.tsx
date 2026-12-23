"use client";

import { useActionState, useState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { formatDate } from "@/lib/dates";
import { keepForm, useFormKey } from "@/lib/keep-form";
import {
  LEAVER_CATEGORIES,
  LEAVER_CATEGORY_LABELS,
  OFFBOARDING_ADVISER_NOTE,
  REDUNDANCY_CHECKS,
  daysText,
  inLieuByDefault,
  isLeaverCategory,
  noticeEndsOn,
  noticePrefill,
  serviceText,
} from "@/lib/offboarding/presets";
import { endEmploymentAction } from "@/server/people/actions";

const CATEGORY_OPTIONS = LEAVER_CATEGORIES.map((c) => ({
  value: c,
  label: LEAVER_CATEGORY_LABELS[c],
}));

const IN_LIEU_OPTIONS = [
  { value: "yes", label: "Pay in lieu" },
  { value: "no", label: "Not paid in lieu" },
];

/**
 * Ends employment on the last working day (slice L2.14): why they leave, the day notice was given
 * (today by default), offboarding preset A's notice from their length of service (HR can change
 * the days, or whether the notice after the last day is paid in lieu, with a reason), and when
 * final pay is due. Closes the employee's current site and project assignments on that day. The record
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
  const inLieuDefault = isLeaverCategory(category)
    ? inLieuByDefault(category)
      ? "paid in lieu"
      : "not paid in lieu (they resigned, or the contract or season ended)"
    : "paid in lieu, unless they resigned or a contract or season ended";

  const formKey = useFormKey(state, JSON.stringify(typed ?? null));
  return (
    <form
      key={formKey}
      action={action}
      onReset={keepForm(state)}
      noValidate
      aria-label="End employment"
      className="flex flex-col gap-4"
    >
      <input type="hidden" name="workerId" value={workerId} />
      <p className="m-0 text-sm">
        {serviceText(prefill.months)} of service: preset A gives {notice}, {daysText(prefill.days)}.
        Given today, it runs to {formatDate(ends)}. The notice days not worked by the last day are{" "}
        {inLieuDefault}. Final pay is due by the last working day.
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
          value={category}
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
          label="Notice given on"
          name="noticeOn"
          type="date"
          min={startDate}
          max={today}
          hint="Leave as today unless notice was given earlier. Not after the last working day."
          defaultValue={typed?.noticeOn ?? today}
          error={errors?.noticeOn}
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
          hint="Needed when you change the notice days or the pay in lieu."
          maxLength={500}
          defaultValue={typed?.noticeReason ?? ""}
          error={errors?.noticeReason}
        />
        <SelectField
          label="Notice after the last day"
          name="noticeInLieu"
          placeholder="As the reason gives"
          options={IN_LIEU_OPTIONS}
          defaultValue={typed?.noticeInLieu ?? ""}
          error={errors?.noticeInLieu}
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
