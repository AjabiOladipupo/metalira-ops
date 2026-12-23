"use client";

import { useActionState, useState, useTransition } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import type { CapabilityPreview } from "@/server/capabilities/types";
import {
  addManualLineAction,
  discardDraftAction,
  downloadInvoicePdfAction,
  makeInvoicePdfAction,
  postAndSendAction,
  postInvoiceAction,
  sendInvoiceAction,
  refreshDraftAction,
  removeManualLineAction,
  type InvoiceFormState,
} from "@/server/business/invoicing/invoice-actions";
import { keepForm, useFormKey } from "@/lib/keep-form";

/**
 * The draft invoice's forms (slice 6.2). Every change takes two presses: the first shows the
 * server's preview (worked out without writing), the second confirms. Editing a field after the
 * preview asks for a fresh one.
 */

type Action = (prev: InvoiceFormState, formData: FormData) => Promise<InvoiceFormState>;

const GRID = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] items-start gap-4";

export function PreviewCard({
  preview,
  testId = "invoice-preview",
}: {
  preview: CapabilityPreview;
  testId?: string;
}) {
  return (
    <div
      data-testid={testId}
      className="@container flex flex-col gap-3 rounded-xl border border-foreground bg-surface p-4"
    >
      <p className="m-0 text-sm font-semibold">{preview.summary}</p>
      {preview.changes.length > 0 ? (
        <dl className="m-0 grid gap-x-6 gap-y-2 text-sm @sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @sm:gap-y-1.5">
          {preview.changes.map((c) => (
            <div key={c.label} className="flex min-w-0 flex-col @sm:contents">
              <dt className="min-w-0 break-words text-fg-muted">{c.label}</dt>
              <dd className="m-0 min-w-0 break-words tabular-nums @sm:text-right">
                {c.before !== undefined ? (
                  <span className="text-fg-muted">{c.before} → </span>
                ) : null}
                {c.after}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}

export function TwoStepForm({
  action,
  hidden,
  label,
  previewLabel,
  confirmLabel,
  pendingLabel,
  children,
  buttonClass = "sm:w-auto sm:self-start sm:px-5",
}: {
  action: Action;
  hidden: Record<string, string>;
  label: string;
  previewLabel: string;
  confirmLabel: string;
  pendingLabel: string;
  children?: (state: InvoiceFormState) => React.ReactNode;
  buttonClass?: string;
}) {
  const [state, formAction] = useActionState<InvoiceFormState, FormData>(action, null);
  const [editedAfter, setEditedAfter] = useState<InvoiceFormState>(null);
  const preview = state?.ok ? state.preview : undefined;
  const confirming = preview !== undefined && editedAfter !== state;
  const formKey = useFormKey(state, JSON.stringify(state?.values ?? null));
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label={label}
      className="flex flex-col gap-4"
      onChange={() => setEditedAfter(state)}
    >
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <input type="hidden" name="intent" value={confirming ? "save" : "preview"} />
      <div key={formKey} className="contents">
        {children?.(state)}
      </div>
      {confirming && preview ? <PreviewCard preview={preview} /> : null}
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      {state?.ok && state.message ? (
        <p role="status" className="m-0 text-sm font-medium">
          {state.message}
        </p>
      ) : null}
      <SubmitButton pendingLabel={pendingLabel} className={buttonClass}>
        {confirming ? confirmLabel : previewLabel}
      </SubmitButton>
    </form>
  );
}

const valueOf = (state: InvoiceFormState, name: string, fallback = "") =>
  state?.values?.[name] ?? fallback;

export function PostInvoiceForm({
  invoiceId,
  expectedSha,
  today,
  earliest,
}: {
  invoiceId: string;
  expectedSha: string;
  today: string;
  /** The earliest issue date allowed: 7 days back, never before the latest posted invoice. */
  earliest: string;
}) {
  return (
    <TwoStepForm
      action={postInvoiceAction}
      hidden={{ invoiceId, expectedSha }}
      label="Post invoice"
      previewLabel="Post invoice"
      confirmLabel="Post it"
      pendingLabel="Posting…"
    >
      {(state) => (
        <Field
          label="Issue date"
          name="issueDate"
          type="date"
          required
          min={earliest}
          max={today}
          defaultValue={valueOf(state, "issueDate", today)}
          hint="Today, or up to 7 days back."
          error={state && !state.ok ? state.fieldErrors?.issueDate : undefined}
        />
      )}
    </TwoStepForm>
  );
}

/**
 * "Post and send" (slice 6.3): one preview for both (the number, dates and total, then who it goes
 * to), then posts, makes the PDF and emails it.
 */
export function PostAndSendForm({
  invoiceId,
  expectedSha,
  today,
  earliest,
}: {
  invoiceId: string;
  expectedSha: string;
  today: string;
  earliest: string;
}) {
  return (
    <TwoStepForm
      action={postAndSendAction}
      hidden={{ invoiceId, expectedSha }}
      label="Post and send"
      previewLabel="Post and send"
      confirmLabel="Post and send it"
      pendingLabel="Posting and sending…"
    >
      {(state) => (
        <Field
          label="Issue date"
          name="issueDate"
          type="date"
          required
          min={earliest}
          max={today}
          defaultValue={valueOf(state, "issueDate", today)}
          hint="Today, or up to 7 days back."
          error={state && !state.ok ? state.fieldErrors?.issueDate : undefined}
        />
      )}
    </TwoStepForm>
  );
}

/** "Send to Coastline (2 billing contacts)", or "Send again" once sent. */
export function SendInvoiceForm({
  invoiceId,
  label,
  again,
}: {
  invoiceId: string;
  /** "Send to Coastline Logistics (2 billing contacts)". */
  label: string;
  again: boolean;
}) {
  return (
    <TwoStepForm
      action={sendInvoiceAction}
      hidden={{ invoiceId }}
      label="Send invoice"
      previewLabel={again ? "Send again" : label}
      confirmLabel="Send it"
      pendingLabel="Sending…"
      buttonClass="h-auto min-h-11 whitespace-normal py-2 sm:w-auto sm:self-start sm:px-5"
    />
  );
}

/** "Make the PDF", when making it after posting failed. Safe to press again. */
export function MakePdfForm({ invoiceId }: { invoiceId: string }) {
  const [state, action] = useActionState<InvoiceFormState, FormData>(makeInvoicePdfAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Make the PDF"
      className="flex flex-col gap-2"
    >
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      {state?.ok && state.message ? (
        <p role="status" className="m-0 text-sm font-medium">
          {state.message}
        </p>
      ) : null}
      <SubmitButton pendingLabel="Making the PDF…" className="sm:w-auto sm:self-start sm:px-5">
        Make the PDF
      </SubmitButton>
    </form>
  );
}

/** "Download PDF": a 60-second link (audited), opened as a download. */
export function DownloadPdfButton({ invoiceId, number }: { invoiceId: string; number: string }) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col gap-1">
      <button
        type="button"
        className="inline-flex h-11 items-center justify-center rounded-lg border border-line px-4 text-sm font-medium text-foreground hover:bg-surface disabled:opacity-60"
        disabled={pending}
        aria-label={`Download ${number} as a PDF`}
        data-testid="invoice-pdf"
        onClick={() =>
          start(async () => {
            setMessage(null);
            const link = await downloadInvoicePdfAction({ invoiceId });
            if (link.ok) window.location.assign(link.url);
            else setMessage(link.message);
          })
        }
      >
        {pending ? "Opening…" : "Download PDF"}
      </button>
      {message ? (
        <span role="alert" className="text-xs text-fg-muted">
          {message}
        </span>
      ) : null}
    </span>
  );
}

export function RefreshDraftForm({
  invoiceId,
  expectedSha,
}: {
  invoiceId: string;
  expectedSha: string;
}) {
  return (
    <TwoStepForm
      action={refreshDraftAction}
      hidden={{ invoiceId, expectedSha }}
      label="Refresh draft"
      previewLabel="Refresh draft"
      confirmLabel="Save the new figures"
      pendingLabel="Working it out…"
    />
  );
}

export function DiscardDraftForm({
  invoiceId,
  expectedSha,
}: {
  invoiceId: string;
  expectedSha: string;
}) {
  return (
    <TwoStepForm
      action={discardDraftAction}
      hidden={{ invoiceId, expectedSha }}
      label="Discard draft"
      previewLabel="Discard"
      confirmLabel="Discard the draft"
      pendingLabel="Discarding…"
    >
      {(state) => (
        <Field
          label="Why discard it?"
          name="reason"
          required
          maxLength={500}
          defaultValue={valueOf(state, "reason")}
          error={state && !state.ok ? state.fieldErrors?.reason : undefined}
        />
      )}
    </TwoStepForm>
  );
}

export function RemoveLineForm({
  invoiceId,
  expectedSha,
  manualIndex,
  description,
}: {
  invoiceId: string;
  expectedSha: string;
  manualIndex: number;
  description: string;
}) {
  return (
    <TwoStepForm
      action={removeManualLineAction}
      hidden={{ invoiceId, expectedSha, manualIndex: String(manualIndex) }}
      label={`Remove ${description}`}
      previewLabel="Remove"
      confirmLabel="Remove the line"
      pendingLabel="Removing…"
      buttonClass="h-9 w-auto self-start px-3 text-[13px]"
    />
  );
}

const CONDITIONS: { name: string; label: string }[] = [
  { name: "clientNamedInvoice", label: "The supplier's invoice is in the client's name" },
  { name: "clientLiable", label: "The client was legally liable to pay it" },
  { name: "atCost", label: "Passed on at cost, with no markup" },
  { name: "onClientInstruction", label: "Paid as the client's agent, on its instructions" },
];

export function AddLineForm({
  invoiceId,
  expectedSha,
  serviceTypes,
}: {
  invoiceId: string;
  expectedSha: string;
  serviceTypes: { value: string; label: string }[];
}) {
  return (
    <TwoStepForm
      action={addManualLineAction}
      hidden={{ invoiceId, expectedSha }}
      label="Add a line"
      previewLabel="Preview the line"
      confirmLabel="Add the line"
      pendingLabel="Working it out…"
    >
      {(state) => {
        const errors = state && !state.ok ? state.fieldErrors : undefined;
        return (
          <>
            <Field
              label="Description"
              name="description"
              required
              maxLength={300}
              defaultValue={valueOf(state, "description")}
              error={errors?.description}
            />
            <div className={GRID}>
              <Field
                label="Quantity"
                name="quantity"
                inputMode="numeric"
                required
                defaultValue={valueOf(state, "quantity", "1")}
                error={errors?.quantity}
              />
              <Field
                label="Rate (₦)"
                name="unitRate"
                inputMode="decimal"
                required
                defaultValue={valueOf(state, "unitRate")}
                error={errors?.unitRate}
              />
              <SelectField
                label="Service type"
                name="serviceType"
                required
                defaultValue={valueOf(state, "serviceType", "services")}
                options={serviceTypes}
                error={errors?.serviceType}
              />
              <Field
                label="WHT rate (%)"
                name="whtRate"
                inputMode="decimal"
                defaultValue={valueOf(state, "whtRate")}
                hint="Leave empty for the service type's rate."
                error={errors?.whtRate}
              />
            </div>
            <Field
              label="Why add it?"
              name="reason"
              required
              maxLength={300}
              defaultValue={valueOf(state, "reason")}
              error={errors?.reason}
            />
            <fieldset className="m-0 flex flex-col gap-2 rounded-xl border border-line p-4">
              <legend className="px-1 text-[13px] font-medium">
                Disbursement (no VAT, no WHT)
              </legend>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  name="disbursement"
                  defaultChecked={valueOf(state, "disbursement") === "on"}
                  className="mt-0.5 size-4 accent-foreground"
                />
                <span>This is a disbursement. All 4 conditions below hold:</span>
              </label>
              {CONDITIONS.map((c) => (
                <label key={c.name} className="flex items-start gap-2 pl-6 text-[13px]">
                  <input
                    type="checkbox"
                    name={c.name}
                    defaultChecked={valueOf(state, c.name) === "on"}
                    className="mt-0.5 size-4 accent-foreground"
                  />
                  <span>{c.label}</span>
                </label>
              ))}
              {errors?.disbursement ? (
                <p className="m-0 text-xs font-medium">{errors.disbursement}</p>
              ) : (
                <p className="m-0 text-xs text-fg-muted">
                  Otherwise VAT applies to the whole line (the accountant, 1 Dec 2026).
                </p>
              )}
            </fieldset>
          </>
        );
      }}
    </TwoStepForm>
  );
}
