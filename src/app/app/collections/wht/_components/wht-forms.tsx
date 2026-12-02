"use client";

import { useActionState, useState, useTransition } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import {
  openWhtScanAction,
  recordWhtCreditNoteAction,
  voidWhtCreditNoteAction,
  type CreditFormState,
} from "@/server/business/collections/credit-note-actions";

import { PreviewCard } from "../../../invoices/_components/invoice-forms";

/**
 * The WHT credit-note tracker's forms (slice 6.7): record a client's WHT credit note for the
 * payments it covers (with an optional scan, checked by its first bytes on the server), void one
 * recorded by mistake, and open a scan. Two presses each: preview, then save. The form isn't
 * re-mounted between them, so the chosen scan stays chosen.
 */

export interface AwaitedOption {
  allocationId: string;
  label: string;
}

export function RecordWhtCreditNoteForm({
  clientId,
  clientName,
  awaited,
  today,
}: {
  clientId: string;
  clientName: string;
  awaited: AwaitedOption[];
  today: string;
}) {
  const [submitting, startSubmit] = useTransition();
  const [state, formAction] = useActionState<CreditFormState, FormData>(
    recordWhtCreditNoteAction,
    null,
  );
  const [chosen, setChosen] = useState<string[]>(awaited.map((a) => a.allocationId));
  const [editedAfter, setEditedAfter] = useState<CreditFormState>(null);
  const preview = state?.ok ? state.preview : undefined;
  const confirming = preview !== undefined && editedAfter !== state;
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form
      // Submitted by hand, not through `action`: React resets a form after an action, which would
      // clear the typed fields and the chosen scan between the preview and the save.
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startSubmit(() => formAction(data));
      }}
      aria-label={`Record a WHT credit note from ${clientName}`}
      className="flex flex-col gap-3"
      onChange={() => setEditedAfter(state)}
    >
      <input type="hidden" name="clientId" value={clientId} />
      <input type="hidden" name="allocationIds" value={chosen.join(",")} />
      <input type="hidden" name="intent" value={confirming ? "save" : "preview"} />
      <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
        <legend className="mb-1 text-[13px] font-medium">Payments it covers</legend>
        {awaited.map((a) => (
          <label key={a.allocationId} className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-4 shrink-0"
              checked={chosen.includes(a.allocationId)}
              onChange={(e) =>
                setChosen((c) =>
                  e.target.checked
                    ? [...c, a.allocationId]
                    : c.filter((id) => id !== a.allocationId),
                )
              }
            />
            <span className="min-w-0 break-words">{a.label}</span>
          </label>
        ))}
      </fieldset>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] items-start gap-3">
        <Field label="Credit note number" name="reference" required error={errors?.reference} />
        <Field
          label="Date on it"
          name="issuedOn"
          type="date"
          max={today}
          required
          error={errors?.issuedOn}
        />
        <Field label="Amount" name="amount" inputMode="decimal" required error={errors?.amount} />
      </div>
      <div className="flex flex-col gap-1.5">
        <label className="text-[13px] font-medium" htmlFor={`scan-${clientId}`}>
          Scan (PDF, PNG or JPEG, up to 1.5 MB; optional)
        </label>
        <input
          id={`scan-${clientId}`}
          type="file"
          name="scan"
          accept="application/pdf,image/png,image/jpeg"
          className="text-sm"
        />
      </div>
      {confirming && preview ? <PreviewCard preview={preview} testId="wht-preview" /> : null}
      <FormAlert
        message={state && !state.ok ? (state.formError ?? errors?.allocationIds) : undefined}
      />
      {state?.ok && state.message ? (
        <p role="status" className="m-0 text-sm font-medium" data-testid="wht-recorded">
          {state.message}
        </p>
      ) : null}
      <SubmitButton
        disabled={submitting}
        pendingLabel={confirming ? "Saving…" : "Checking…"}
        className="sm:w-auto sm:self-start sm:px-5"
      >
        {confirming ? "Record it" : "Record WHT credit note"}
      </SubmitButton>
    </form>
  );
}

export function VoidWhtCreditNoteForm({ id, reference }: { id: string; reference: string }) {
  const [submitting, startSubmit] = useTransition();
  const [state, formAction] = useActionState<CreditFormState, FormData>(
    voidWhtCreditNoteAction,
    null,
  );
  const [editedAfter, setEditedAfter] = useState<CreditFormState>(null);
  const preview = state?.ok ? state.preview : undefined;
  const confirming = preview !== undefined && editedAfter !== state;
  return (
    <form
      // Submitted by hand, not through `action`: React resets a form after an action, which would
      // clear the typed fields and the chosen scan between the preview and the save.
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startSubmit(() => formAction(data));
      }}
      aria-label={`Void ${reference}`}
      className="flex flex-col gap-2"
      onChange={() => setEditedAfter(state)}
    >
      <input type="hidden" name="whtCreditNoteId" value={id} />
      <input type="hidden" name="intent" value={confirming ? "save" : "preview"} />
      <Field label="Why void it" name="reason" required />
      {confirming && preview ? <PreviewCard preview={preview} testId="wht-void-preview" /> : null}
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      {state?.ok && state.message ? (
        <p role="status" className="m-0 text-[13px] font-medium">
          {state.message}
        </p>
      ) : null}
      <SubmitButton
        disabled={submitting}
        pendingLabel="Voiding…"
        className="sm:w-auto sm:self-start sm:px-4"
      >
        {confirming ? "Void it" : "Void"}
      </SubmitButton>
    </form>
  );
}

export function OpenScanButton({ id }: { id: string }) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col gap-1">
      <button
        type="button"
        disabled={pending}
        className="self-start text-[13px] font-semibold text-signal disabled:opacity-60"
        onClick={() =>
          start(async () => {
            setMessage(null);
            const r = await openWhtScanAction({ whtCreditNoteId: id });
            if (r.ok) window.location.assign(r.url);
            else setMessage(r.message);
          })
        }
      >
        {pending ? "Opening…" : "Open the scan"}
      </button>
      {message ? (
        <span role="alert" className="text-xs text-fg-muted">
          {message}
        </span>
      ) : null}
    </span>
  );
}
