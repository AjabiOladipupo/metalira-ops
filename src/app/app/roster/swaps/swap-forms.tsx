"use client";

import Link from "next/link";
import { useActionState, useId } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { StatusDot } from "@/components/status";
import { keepForm } from "@/lib/keep-form";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import {
  decideShiftClaimAction,
  postOpenShiftAction,
  saveSwapSettingsAction,
  takeDownOfferAction,
} from "@/server/workforce/shift-swap-actions";

function Said({ state }: { state: CompanyFormState }) {
  return state?.ok ? (
    <p role="status" className="m-0 text-sm font-semibold">
      {state.message}
    </p>
  ) : (
    <FormAlert message={state?.formError} />
  );
}

export function SwapSettingsForm({
  enabled,
  noticeHours,
}: {
  enabled: boolean;
  noticeHours: number;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(saveSwapSettingsAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Shift swap settings"
      className="flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-start gap-3">
        <SelectField
          label="Shift swaps and open shifts"
          name="enabled"
          className="w-full sm:w-56"
          defaultValue={enabled ? "on" : "off"}
          options={[
            { value: "off", label: "Off" },
            { value: "on", label: "On" },
          ]}
        />
        <Field
          label="Hours of notice for a swap"
          name="noticeHours"
          type="number"
          min={0}
          max={336}
          className="w-full sm:w-56"
          defaultValue={String(noticeHours)}
          error={state && !state.ok ? state.fieldErrors?.noticeHours : undefined}
        />
      </div>
      <Said state={state} />
      <SubmitButton pendingLabel="Saving…" className="sm:w-auto sm:self-start sm:px-5">
        Save
      </SubmitButton>
    </form>
  );
}

export function DecideForm({ claimId, name }: { claimId: string; name: string }) {
  const [state, action] = useActionState<CompanyFormState, FormData>(decideShiftClaimAction, null);
  const id = useId();
  if (state?.ok) return <Said state={state} />;
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label={`Decide ${name}'s request`}
      className="flex flex-col gap-2"
    >
      <input type="hidden" name="claimId" value={claimId} />
      <label htmlFor={id} className="sr-only">
        Reason if you decline
      </label>
      <input
        id={id}
        name="reason"
        maxLength={200}
        placeholder="Reason if you decline (optional)"
        className="h-11 w-full min-w-0 rounded-lg border border-line bg-background px-3 text-[15px]"
      />
      <FormAlert message={state?.formError} />
      <div className="flex gap-2">
        <button
          type="submit"
          name="decision"
          value="approve"
          className="h-11 flex-1 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground sm:flex-none"
        >
          Approve
        </button>
        <button
          type="submit"
          name="decision"
          value="decline"
          className="h-11 flex-1 rounded-lg border border-line px-4 text-sm font-medium sm:flex-none"
        >
          Decline
        </button>
      </div>
    </form>
  );
}

/** One waiting request with what stops it or what it costs, and the decision (also the inbox's). */
export function ClaimDecision({
  claim,
  lines,
}: {
  claim: { id: string; worker_name: string; problem: string | null };
  /** The "Costs more" lines, already worded. */
  lines: readonly string[];
}) {
  return (
    <>
      {claim.problem ? (
        <p className="m-0 text-sm font-medium">Can&apos;t be approved: {claim.problem}</p>
      ) : (
        lines.map((line) => (
          <p key={line} className="m-0 flex items-start gap-2 text-sm font-medium">
            <StatusDot tone="action" className="mt-1.5" />
            <span>{line}</span>
          </p>
        ))
      )}
      <DecideForm claimId={claim.id} name={claim.worker_name} />
    </>
  );
}

export function TakeDownForm({ offerId }: { offerId: string }) {
  const [state, action] = useActionState<CompanyFormState, FormData>(takeDownOfferAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-2">
      <input type="hidden" name="offerId" value={offerId} />
      <Said state={state} />
      <SubmitButton
        variant="outline"
        pendingLabel="Taking down…"
        className="w-auto self-start px-4"
      >
        Take down
      </SubmitButton>
    </form>
  );
}

export function PostOpenShiftForm({
  posts,
  today,
}: {
  posts: { value: string; label: string }[];
  today: string;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(postOpenShiftAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Post an open shift"
      className="flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-start gap-3">
        <SelectField
          label="Post"
          name="postId"
          required
          className="w-full sm:w-80"
          options={posts}
          placeholder="Choose a post"
        />
        <Field
          label="Day"
          name="date"
          type="date"
          min={today}
          required
          className="w-full sm:w-48"
        />
      </div>
      <Said state={state} />
      <SubmitButton pendingLabel="Posting…" className="sm:w-auto sm:self-start sm:px-5">
        Post open shift
      </SubmitButton>
      <p className="m-0 text-xs text-fg-muted">
        The week&apos;s <Link href="/app/roster">rota</Link> must be published first, and the shift
        must still need someone.
      </p>
    </form>
  );
}
