"use client";

import { useActionState, useId, useState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import {
  decideReviewAction,
  issueReviewLinkAction,
  removeMilestoneAction,
  requestReviewAction,
  setMilestoneAction,
} from "@/server/projects/review-actions";
import { keepForm } from "@/lib/keep-form";

/**
 * A project phase's sign-off forms (slice 8.5, docs/PHASE_8.md "What 8.5 built"): set, change or
 * remove its milestone, ask for sign-off, approve, return or withdraw a review, and make the
 * client's accept link. Each posts to a Server Action that goes through `mutate()`; the database
 * checks everything again (the version seen, the amount in kobo, who decides, two people).
 */

const GRID = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] items-start gap-4";

export interface Option {
  value: string;
  label: string;
}

function Saved({ state, testId }: { state: CompanyFormState; testId?: string }) {
  if (!state?.ok) return null;
  return (
    <p role="status" className="m-0 text-sm font-medium" data-testid={testId}>
      {state.message}
    </p>
  );
}

function TextArea({
  label,
  name,
  defaultValue,
  error,
  hint,
  maxLength,
  required = false,
}: {
  label: string;
  name: string;
  defaultValue: string;
  error?: string;
  hint?: string;
  maxLength: number;
  required?: boolean;
}) {
  const id = useId();
  const note = error ?? hint;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">
        {label}
        {required ? null : <span className="font-normal text-fg-muted"> (optional)</span>}
      </label>
      <textarea
        id={id}
        name={name}
        rows={3}
        maxLength={maxLength}
        required={required}
        defaultValue={defaultValue}
        aria-invalid={error ? true : undefined}
        aria-describedby={note ? `${id}-note` : undefined}
        className="w-full min-w-0 rounded-lg border border-line bg-background px-3 py-2.5 text-[15px] text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal aria-invalid:border-foreground"
      />
      {note ? (
        <p
          id={`${id}-note`}
          className={cn("m-0 text-xs", error ? "font-medium text-foreground" : "text-fg-muted")}
        >
          {note}
        </p>
      ) : null}
    </div>
  );
}

/** "Set milestone", or with `current` "Save change" (the next version, with a reason). */
export function MilestoneForm({
  projectId,
  phaseId,
  serviceTypes,
  defaultServiceType,
  current,
  canSetWht = false,
}: {
  projectId: string;
  phaseId: string;
  serviceTypes: Option[];
  defaultServiceType: string;
  /** Slice 8.7 (review L2): only owner, super admin or Finance set a rate other than the usual. */
  canSetWht?: boolean;
  current?: { version: number; amount: string; serviceType: string; whtRate: string };
}) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(setMilestoneAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const values = state && !state.ok ? state.values : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label={current ? "Change the amount" : "Set an amount"}
      className="flex flex-col gap-3"
      data-testid={current ? "milestone-change-form" : "milestone-form"}
    >
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="phaseId" value={phaseId} />
      {current ? <input type="hidden" name="baseVersion" value={current.version} /> : null}
      <div className={GRID}>
        <Field
          label="Amount before VAT (₦)"
          name="amount"
          inputMode="decimal"
          required
          autoComplete="off"
          placeholder="1500000"
          defaultValue={values?.amount ?? current?.amount ?? ""}
          error={errors?.amount}
        />
        <SelectField
          label="What it pays for"
          name="serviceType"
          required
          defaultValue={values?.serviceType ?? current?.serviceType ?? defaultServiceType}
          options={serviceTypes}
          error={errors?.serviceType}
        />
        <Field
          label="WHT rate (%)"
          name="whtRate"
          inputMode="decimal"
          autoComplete="off"
          placeholder="Its usual rate"
          defaultValue={values?.whtRate ?? current?.whtRate ?? ""}
          error={errors?.whtRate}
          hint={
            canSetWht
              ? "Leave empty for the usual rate of what it pays for."
              : "Leave empty for the usual rate of what it pays for. Only an owner, a super admin or Finance sets another rate."
          }
        />
      </div>
      {current ? (
        <Field
          label="Why it changes"
          name="reason"
          required
          maxLength={500}
          defaultValue={values?.reason ?? ""}
          error={errors?.reason}
          hint="Kept with the new version. The old amount stays in the history."
        />
      ) : null}
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      <SubmitButton pendingLabel="Saving…" className="sm:w-auto sm:self-start sm:px-5">
        {current ? "Save change" : "Set amount"}
      </SubmitButton>
      <Saved state={state} testId={current ? "milestone-changed" : "milestone-set"} />
    </form>
  );
}

/** "Remove milestone": its last version, with a reason. */
export function RemoveMilestoneForm({
  projectId,
  phaseId,
  version,
}: {
  projectId: string;
  phaseId: string;
  version: number;
}) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(
    removeMilestoneAction,
    null,
  );
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Remove the amount"
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="phaseId" value={phaseId} />
      <input type="hidden" name="baseVersion" value={version} />
      <Field
        label="Why it is removed"
        name="reason"
        required
        maxLength={500}
        error={errors?.reason}
      />
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      <SubmitButton pendingLabel="Removing…" className="sm:w-auto sm:self-start sm:px-5">
        Remove milestone
      </SubmitButton>
      <Saved state={state} testId="milestone-removed" />
    </form>
  );
}

/** "Ask for sign-off", with what was handed over. */
export function RequestReviewForm({ projectId, phaseId }: { projectId: string; phaseId: string }) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(requestReviewAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const values = state && !state.ok ? state.values : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Ask for a stage check"
      className="flex flex-col gap-3"
      data-testid="review-request-form"
    >
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="phaseId" value={phaseId} />
      <TextArea
        label="What was handed over"
        name="note"
        required
        maxLength={1000}
        defaultValue={values?.note ?? ""}
        error={errors?.note}
        hint="The person who checks it, and the client if you send a link, read this."
      />
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      <SubmitButton pendingLabel="Sending…" className="sm:w-auto sm:self-start sm:px-5">
        Ask for a stage check
      </SubmitButton>
      <Saved state={state} testId="review-requested" />
    </form>
  );
}

/** "Sign off" or "Return" (a decider), or "Withdraw" (the person who asked). */
export function DecideReviewForm({
  projectId,
  reviewId,
  mode,
}: {
  projectId: string;
  reviewId: string;
  mode: "decide" | "withdraw";
}) {
  const [state, formAction, pending] = useActionState<CompanyFormState, FormData>(
    decideReviewAction,
    null,
  );
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const values = state && !state.ok ? state.values : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label={mode === "decide" ? "Decide the stage check" : "Withdraw the stage check"}
      className="flex flex-col gap-3"
      data-testid={mode === "decide" ? "review-decide-form" : "review-withdraw-form"}
    >
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="reviewId" value={reviewId} />
      {mode === "decide" ? (
        <TextArea
          label="Reason"
          name="reason"
          maxLength={1000}
          defaultValue={values?.reason ?? ""}
          error={errors?.reason}
          hint="Needed to return it: say what is left to do."
        />
      ) : (
        <input type="hidden" name="decision" value="withdrawn" />
      )}
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      <div className="flex flex-wrap gap-2">
        {mode === "decide" ? (
          <>
            <Button type="submit" name="decision" value="approved" size="sm" disabled={pending}>
              Approve
            </Button>
            <Button
              type="submit"
              name="decision"
              value="returned"
              variant="outline"
              size="sm"
              disabled={pending}
            >
              Return
            </Button>
          </>
        ) : (
          <Button type="submit" variant="outline" size="sm" disabled={pending}>
            {pending ? "Withdrawing…" : "Withdraw"}
          </Button>
        )}
      </div>
      <Saved state={state} testId="review-decided" />
    </form>
  );
}

/** "Make a client link" (a new one ends the one before). */
export function IssueLinkForm({
  projectId,
  reviewId,
  again,
}: {
  projectId: string;
  reviewId: string;
  again: boolean;
}) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(
    issueReviewLinkAction,
    null,
  );
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Make a client link"
      className="flex flex-col gap-2"
    >
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="reviewId" value={reviewId} />
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      <SubmitButton pendingLabel="Making…" className="sm:w-auto sm:self-start sm:px-5">
        {again ? "Make a new client link" : "Make a client link"}
      </SubmitButton>
      <Saved state={state} testId="review-link-issued" />
    </form>
  );
}

/** The client link, to copy and send by your own email. */
export function CopyLink({ link, expires }: { link: string; expires: string }) {
  const [copied, setCopied] = useState(false);
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <label className="text-[13px] font-medium" htmlFor={id}>
        Client accept link, until {expires}
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id={id}
          readOnly
          value={link}
          data-testid="review-accept-link"
          onFocus={(e) => e.currentTarget.select()}
          className="h-11 min-w-0 flex-[1_1_240px] rounded-lg border border-line bg-background px-3 font-mono text-[13px]"
        />
        <Button
          type="button"
          variant="outline"
          className="h-11 rounded-lg"
          onClick={() => {
            void navigator.clipboard?.writeText(link).then(() => setCopied(true));
          }}
        >
          {copied ? "Copied" : "Copy link"}
        </Button>
      </div>
      <p className="m-0 text-xs text-fg-muted">
        Anyone with this link can sign the phase off for the client. Send it only to your client.
      </p>
    </div>
  );
}
