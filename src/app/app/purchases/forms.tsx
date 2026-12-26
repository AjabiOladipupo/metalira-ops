"use client";

import { useRouter } from "next/navigation";
import { useActionState, useState, useTransition } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import { DOCUMENT_ACCEPT, DOCUMENT_TYPE_HINT, checkChosenFile } from "@/lib/contract-documents";
import { keepForm } from "@/lib/keep-form";
import { PURCHASE_QUOTES_BUCKET, type PurchaseStep } from "@/lib/purchases";
import { createBrowserSupabase } from "@/lib/supabase/client";
import {
  decidePurchaseAction,
  savePurchaseAction,
  startPurchaseQuoteAction,
  withdrawPurchaseAction,
} from "@/server/business/purchase-actions";

export interface PurchaseFormValues {
  requestId: string;
  version: number;
  title: string;
  reason: string;
  amount: string;
  neededBy: string;
  quoteId: string | null;
}

const AREA = "rounded-lg border border-line bg-background px-3 py-2 text-base";

/** Sends a new request, or changes one, which starts the approvals again. */
export function PurchaseForm({ values, today }: { values?: PurchaseFormValues; today: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [, startTransition] = useTransition();

  async function submit(form: HTMLFormElement) {
    const data = new FormData(form);
    const file = data.get("quote");
    data.delete("quote");
    setResult(null);
    setBusy(true);
    try {
      let quoteId = values?.quoteId ?? "";
      if (file instanceof File && file.name) {
        const chosen = checkChosenFile(file);
        if (!chosen.ok) return setResult({ ok: false, message: chosen.message });
        const started = await startPurchaseQuoteAction({ fileName: file.name, size: file.size });
        if (!started.ok) return setResult(started);
        const { error } = await createBrowserSupabase()
          .storage.from(PURCHASE_QUOTES_BUCKET)
          .uploadToSignedUrl(started.path, started.token, file, {
            contentType: started.contentType,
          });
        if (error) {
          return setResult({
            ok: false,
            message: "The upload didn't finish. Check your connection and try again.",
          });
        }
        quoteId = started.quoteId;
      }
      data.set("quoteId", quoteId);
      const saved = await savePurchaseAction(null, data);
      setResult(saved);
      if (saved?.ok) {
        if (!values) form.reset();
        startTransition(() => router.refresh());
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      aria-label={values ? "Change the request" : "Ask to buy something"}
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(event.currentTarget);
      }}
    >
      {values ? (
        <>
          <input type="hidden" name="requestId" value={values.requestId} />
          <input type="hidden" name="version" value={values.version} />
          <p className="m-0 text-sm text-fg-muted">A change starts the approvals again.</p>
        </>
      ) : null}
      <Field
        label="What you want to buy"
        name="title"
        required
        maxLength={120}
        defaultValue={values?.title}
      />
      <label className="flex flex-col gap-1.5 text-[13px] font-medium">
        Why
        <textarea
          name="reason"
          required
          maxLength={500}
          rows={3}
          defaultValue={values?.reason}
          className={AREA}
        />
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="About how much (₦)"
          name="amount"
          inputMode="decimal"
          required
          defaultValue={values?.amount}
        />
        <Field
          label="Needed by"
          name="neededBy"
          type="date"
          required
          min={values ? undefined : today}
          defaultValue={values?.neededBy}
        />
      </div>
      <label className="flex flex-col gap-1.5 text-[13px] font-medium">
        {values?.quoteId ? "Replace the quote (optional)" : "Quote (optional)"}
        <input type="file" name="quote" accept={DOCUMENT_ACCEPT} className="min-h-11 text-sm" />
        <span className="text-xs font-normal text-fg-muted">{DOCUMENT_TYPE_HINT}</span>
      </label>
      <Button type="submit" disabled={busy} className="h-11 rounded-lg">
        {busy ? "Sending…" : values ? "Send again" : "Send for approval"}
      </Button>
      {result?.ok ? (
        <p role="status" className="m-0 text-sm font-medium">
          {result.message}
        </p>
      ) : (
        <FormAlert message={result?.message} />
      )}
    </form>
  );
}

export function DecideForm({
  requestId,
  version,
  step,
}: {
  requestId: string;
  version: number;
  step: PurchaseStep | "reject_only";
}) {
  const [state, action] = useActionState(decidePurchaseAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-2">
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="version" value={version} />
      {step === "reject_only" ? (
        <p className="m-0 text-sm">
          The person who asked is no longer a manager here, so this can only be turned down.
        </p>
      ) : null}
      <label className="flex flex-col gap-1.5 text-[13px] font-medium">
        Why not (needed for a no)
        <textarea name="why" maxLength={300} rows={2} className={AREA} />
      </label>
      <div className="flex gap-2">
        {step === "reject_only" ? null : (
          <Button type="submit" name="decision" value="approve" className="h-11 flex-1">
            {step === "first" ? "Approve, send to the owner" : "Approve"}
          </Button>
        )}
        <Button type="submit" name="decision" value="reject" variant="outline" className="h-11">
          Don&apos;t approve
        </Button>
      </div>
      {state && !state.ok ? <FormAlert message={state.message} /> : null}
    </form>
  );
}

export function WithdrawForm({ requestId }: { requestId: string }) {
  const [state, action] = useActionState(withdrawPurchaseAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-2">
      <input type="hidden" name="requestId" value={requestId} />
      <SubmitButton variant="outline" pendingLabel="Saving…">
        Take it back
      </SubmitButton>
      {state && !state.ok ? <FormAlert message={state.message} /> : null}
    </form>
  );
}
