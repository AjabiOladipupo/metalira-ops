"use client";

import { useActionState, useState, useTransition } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { VAT_PROOF_KINDS, VAT_PROOF_KIND_LABELS } from "@/lib/billing/withholding-evidence";
import {
  openVatProofScanAction,
  openWhtScanAction,
  recordVatProofAction,
  recordWhtCreditNoteAction,
  spreadWhtCreditNoteAction,
  voidVatProofAction,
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

export interface InvoiceOption {
  invoiceId: string;
  label: string;
}

/**
 * Record a client's WHT credit note (AC.1): over an invoice, spread in proportion over its part
 * payments (the accountant's answer 2), or over the payments the client's schedule names.
 */
export function RecordWhtCreditNoteForm({
  clientId,
  clientName,
  awaited,
  invoices,
  today,
}: {
  clientId: string;
  clientName: string;
  awaited: AwaitedOption[];
  invoices: InvoiceOption[];
  today: string;
}) {
  const [split, setSplit] = useState<"invoice" | "payments">(
    invoices.length > 0 ? "invoice" : "payments",
  );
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
      <input type="hidden" name="split" value={split} />
      {split === "payments" ? (
        <input type="hidden" name="allocationIds" value={chosen.join(",")} />
      ) : null}
      <input type="hidden" name="intent" value={confirming ? "save" : "preview"} />
      <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
        <legend className="mb-1 text-[13px] font-medium">What it covers</legend>
        <label className="flex items-start gap-2 text-sm">
          <input
            data-kept
            type="radio"
            className="mt-0.5 size-4 shrink-0"
            checked={split === "invoice"}
            disabled={invoices.length === 0}
            onChange={() => setSplit("invoice")}
          />
          <span>One invoice, shared over its payments in proportion to what each paid</span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input
            data-kept
            type="radio"
            className="mt-0.5 size-4 shrink-0"
            checked={split === "payments"}
            onChange={() => setSplit("payments")}
          />
          <span>The payments the client&apos;s schedule names</span>
        </label>
      </fieldset>
      {split === "invoice" ? (
        <SelectField
          label="Invoice"
          name="invoiceId"
          options={invoices.map((i) => ({ value: i.invoiceId, label: i.label }))}
          defaultValue={invoices[0]?.invoiceId}
          error={errors?.invoiceId}
        />
      ) : (
        <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
          <legend className="mb-1 text-[13px] font-medium">Payments it covers</legend>
          {awaited.map((a) => (
            <label key={a.allocationId} className="flex items-start gap-2 text-sm">
              <input
                data-kept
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
      )}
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

/** Give an invoice-wide note's waiting share to the invoice's payments made since (AC.1). */
export function SpreadWhtCreditNoteForm({ id, reference }: { id: string; reference: string }) {
  const [submitting, startSubmit] = useTransition();
  const [state, formAction] = useActionState<CreditFormState, FormData>(
    spreadWhtCreditNoteAction,
    null,
  );
  const preview = state?.ok ? state.preview : undefined;
  const confirming = preview !== undefined;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startSubmit(() => formAction(data));
      }}
      aria-label={`Spread ${reference} over new payments`}
      className="flex flex-col gap-2"
    >
      <input type="hidden" name="whtCreditNoteId" value={id} />
      <input type="hidden" name="intent" value={confirming ? "save" : "preview"} />
      {confirming && preview ? <PreviewCard preview={preview} testId="wht-spread-preview" /> : null}
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      {state?.ok && state.message ? (
        <p role="status" className="m-0 text-[13px] font-medium">
          {state.message}
        </p>
      ) : null}
      <SubmitButton
        disabled={submitting}
        pendingLabel="Checking…"
        className="sm:w-auto sm:self-start sm:px-4"
      >
        {confirming ? "Spread it" : "Spread over new payments"}
      </SubmitButton>
    </form>
  );
}

const KIND_OPTIONS = VAT_PROOF_KINDS.map((k) => ({ value: k, label: VAT_PROOF_KIND_LABELS[k] }));

/** Record a client's proof of VAT withheld for the payments it covers (AC.1, answer 10). */
export function RecordVatProofForm({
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
  const [state, formAction] = useActionState<CreditFormState, FormData>(recordVatProofAction, null);
  const [chosen, setChosen] = useState<string[]>(awaited.map((a) => a.allocationId));
  const [editedAfter, setEditedAfter] = useState<CreditFormState>(null);
  const preview = state?.ok ? state.preview : undefined;
  const confirming = preview !== undefined && editedAfter !== state;
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startSubmit(() => formAction(data));
      }}
      aria-label={`Record proof of VAT withheld from ${clientName}`}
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
              data-kept
              type="checkbox"
              className="mt-0.5 size-4 shrink-0"
              checked={chosen.includes(a.allocationId)}
              onChange={(e) =>
                setChosen((c) =>
                  e.target.checked ? [...c, a.allocationId] : c.filter((x) => x !== a.allocationId),
                )
              }
            />
            <span className="min-w-0 break-words">{a.label}</span>
          </label>
        ))}
      </fieldset>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] items-start gap-3">
        <SelectField
          label="What they sent"
          name="kind"
          options={KIND_OPTIONS}
          defaultValue="schedule"
          error={errors?.kind}
        />
        <Field label="Number on it" name="reference" required error={errors?.reference} />
        <Field
          label="Date on it"
          name="issuedOn"
          type="date"
          max={today}
          required
          error={errors?.issuedOn}
        />
        <Field
          label="VAT amount"
          name="amount"
          inputMode="decimal"
          required
          error={errors?.amount}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <label className="text-[13px] font-medium" htmlFor={`vat-scan-${clientId}`}>
          Scan (PDF, PNG or JPEG, up to 1.5 MB; optional)
        </label>
        <input
          id={`vat-scan-${clientId}`}
          type="file"
          name="scan"
          accept="application/pdf,image/png,image/jpeg"
          className="text-sm"
        />
      </div>
      {confirming && preview ? <PreviewCard preview={preview} testId="vat-proof-preview" /> : null}
      <FormAlert
        message={state && !state.ok ? (state.formError ?? errors?.allocationIds) : undefined}
      />
      {state?.ok && state.message ? (
        <p role="status" className="m-0 text-sm font-medium" data-testid="vat-proof-recorded">
          {state.message}
        </p>
      ) : null}
      <SubmitButton
        disabled={submitting}
        pendingLabel={confirming ? "Saving…" : "Checking…"}
        className="sm:w-auto sm:self-start sm:px-5"
      >
        {confirming ? "Record it" : "Record proof"}
      </SubmitButton>
    </form>
  );
}

export function VoidVatProofForm({ id, reference }: { id: string; reference: string }) {
  const [submitting, startSubmit] = useTransition();
  const [state, formAction] = useActionState<CreditFormState, FormData>(voidVatProofAction, null);
  const [editedAfter, setEditedAfter] = useState<CreditFormState>(null);
  const preview = state?.ok ? state.preview : undefined;
  const confirming = preview !== undefined && editedAfter !== state;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startSubmit(() => formAction(data));
      }}
      aria-label={`Void ${reference}`}
      className="flex flex-col gap-2"
      onChange={() => setEditedAfter(state)}
    >
      <input type="hidden" name="proofId" value={id} />
      <input type="hidden" name="intent" value={confirming ? "save" : "preview"} />
      <Field label="Why void it" name="reason" required />
      {confirming && preview ? <PreviewCard preview={preview} testId="vat-void-preview" /> : null}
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

export function OpenVatProofScanButton({ id }: { id: string }) {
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
            const r = await openVatProofScanAction({ proofId: id });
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
