"use client";

import { useActionState, useState, useTransition } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import {
  downloadCreditNotePdfAction,
  postCreditNoteAction,
  sendCreditNoteAction,
  type CreditFormState,
} from "@/server/business/collections/credit-note-actions";
import { keepForm, useFormKey } from "@/lib/keep-form";

import { PreviewCard } from "./invoice-forms";

/**
 * "Credit this invoice" and a credit note's Send and Download (slice 6.7). Every change takes two
 * presses: the first shows the server's preview (the invoice before and after, what goes to the
 * client's credit, the Work Units freed), the second posts. Editing anything after the preview
 * asks for a fresh one, so the total the database checks is the one on the screen.
 */

export interface CreditLineOption {
  id: string;
  position: number;
  description: string;
  /** What is left to credit, formatted. */
  left: string;
  /** Lines with Work Units or day ranges can be billed again. */
  canBillAgain: boolean;
  /** Slice 7.4: a rebilled cost goes back to Ready to bill when credited in full. */
  rebilledCost?: boolean;
  /** Slice 8.5: a project milestone line goes back to Ready to bill when credited in full. */
  milestone?: boolean;
}

const valueOf = (state: CreditFormState, name: string) => state?.values?.[name];

export function CreditInvoiceForm({
  invoiceId,
  lines,
  canSend,
}: {
  invoiceId: string;
  lines: CreditLineOption[];
  canSend: boolean;
}) {
  const [state, formAction] = useActionState<CreditFormState, FormData>(postCreditNoteAction, null);
  const [editedAfter, setEditedAfter] = useState<CreditFormState>(null);
  const preview = state?.ok ? state.preview : undefined;
  const confirming = preview !== undefined && editedAfter !== state;
  const whole = valueOf(state, "whole") === "on";
  const formKey = useFormKey(state, JSON.stringify(state?.values ?? null));
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Credit this invoice"
      className="flex flex-col gap-4"
      onChange={() => setEditedAfter(state)}
    >
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <input type="hidden" name="intent" value={confirming ? "save" : "preview"} />
      <div key={formKey} className="contents">
        {confirming && state?.values?.expectedTotal ? (
          <input type="hidden" name="expectedTotal" value={state.values.expectedTotal} />
        ) : null}
        {confirming && state?.values?.expectedOutstanding ? (
          <input
            type="hidden"
            name="expectedOutstanding"
            value={state.values.expectedOutstanding}
          />
        ) : null}
        <label className="flex items-center gap-2 text-sm font-medium">
          <input type="checkbox" name="whole" defaultChecked={whole} className="size-4" />
          Credit the whole invoice
        </label>
        <fieldset className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
          <legend className="mb-2 text-sm font-semibold">Or choose lines</legend>
          {lines.map((l) => (
            <div
              key={l.id}
              className="flex flex-col gap-2 rounded-xl border border-line p-3"
              data-testid="credit-line"
            >
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  name={`line_${l.id}`}
                  defaultChecked={valueOf(state, `line_${l.id}`) === "on"}
                  className="mt-0.5 size-4 shrink-0"
                  aria-label={`Credit line ${l.position}`}
                />
                <span className="min-w-0 break-words">
                  <span className="font-medium">
                    {l.position}. {l.description}
                  </span>
                  <span className="block text-[13px] text-fg-muted">{l.left} left to credit</span>
                  {l.rebilledCost ? (
                    <span className="block text-[13px] text-fg-muted">
                      Credited in full, the cost goes back to Ready to bill
                    </span>
                  ) : null}
                  {l.milestone ? (
                    <span className="block text-[13px] text-fg-muted">
                      Credited in full, the milestone goes back to Ready to bill
                    </span>
                  ) : null}
                </span>
              </label>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] items-end gap-3 pl-6">
                <Field
                  label="Amount (leave empty for all of it)"
                  name={`amount_${l.id}`}
                  inputMode="decimal"
                  defaultValue={valueOf(state, `amount_${l.id}`) ?? ""}
                />
                {l.canBillAgain ? (
                  <label className="flex items-center gap-2 pb-2 text-sm">
                    <input
                      type="checkbox"
                      name={`again_${l.id}`}
                      defaultChecked={valueOf(state, `again_${l.id}`) === "on"}
                      className="size-4"
                      aria-label={`Bill line ${l.position} again`}
                    />
                    Bill its work again
                  </label>
                ) : null}
              </div>
            </div>
          ))}
        </fieldset>
        <Field
          label="Reason"
          name="reason"
          required
          defaultValue={valueOf(state, "reason") ?? ""}
          error={state && !state.ok ? state.fieldErrors?.reason : undefined}
        />
        {canSend ? (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              name="send"
              defaultChecked={valueOf(state, "send") === "on"}
              className="size-4"
            />
            Email it to the client&apos;s billing contacts
          </label>
        ) : null}
      </div>
      {confirming && preview ? <PreviewCard preview={preview} testId="credit-preview" /> : null}
      <FormAlert
        message={
          state && !state.ok
            ? (state.formError ?? state.fieldErrors?.whole ?? state.fieldErrors?.reason)
            : undefined
        }
      />
      {state?.ok && state.message ? (
        <p role="status" className="m-0 text-sm font-medium" data-testid="credit-posted">
          {state.message}
        </p>
      ) : null}
      <SubmitButton
        pendingLabel={confirming ? "Posting…" : "Working it out…"}
        className="sm:w-auto sm:self-start sm:px-5"
      >
        {confirming ? "Post credit note" : "Preview credit note"}
      </SubmitButton>
    </form>
  );
}

export function SendCreditNoteForm({
  creditNoteId,
  label,
}: {
  creditNoteId: string;
  label: string;
}) {
  const [state, formAction] = useActionState<CreditFormState, FormData>(sendCreditNoteAction, null);
  const preview = state?.ok ? state.preview : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label={label}
      className="flex flex-col gap-2"
    >
      <input type="hidden" name="creditNoteId" value={creditNoteId} />
      <input type="hidden" name="intent" value={preview ? "save" : "preview"} />
      {preview ? <PreviewCard preview={preview} testId="credit-send-preview" /> : null}
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      {state?.ok && state.message ? (
        <p role="status" className="m-0 text-[13px] font-medium">
          {state.message}
        </p>
      ) : null}
      <SubmitButton pendingLabel="Sending…" className="sm:w-auto sm:self-start sm:px-4">
        {preview ? "Send it" : label}
      </SubmitButton>
    </form>
  );
}

export function DownloadCreditNoteButton({
  creditNoteId,
  number,
}: {
  creditNoteId: string;
  number: string;
}) {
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
            const r = await downloadCreditNotePdfAction({ creditNoteId });
            if (r.ok) window.location.assign(r.url);
            else setMessage(r.message);
          })
        }
      >
        {pending ? "Opening…" : `Download ${number}`}
      </button>
      {message ? (
        <span role="alert" className="text-xs text-fg-muted">
          {message}
        </span>
      ) : null}
    </span>
  );
}
