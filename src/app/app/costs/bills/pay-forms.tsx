"use client";

import { useActionState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { keepForm } from "@/lib/keep-form";
import {
  billBatchDownloadAction,
  billBatchPaidAction,
  billBatchVoidAction,
  billBounceAction,
  billFileMakeAction,
  decideBillAction,
  type BillPayState,
} from "@/server/revenue/bill-payment-actions";

const INPUT = "h-11 w-full rounded-lg border border-line bg-background px-3 text-base";
const LABEL = "flex flex-col gap-1 text-sm font-medium";
const CHECK = "flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium";

function Said({ state }: { state: BillPayState }) {
  return state?.ok ? (
    <p role="status" className="m-0 text-sm font-medium">
      {state.message}
    </p>
  ) : (
    <FormAlert message={state?.message} />
  );
}

export function DecideBillForm({ billId, canApprove }: { billId: string; canApprove: boolean }) {
  const [state, action] = useActionState(decideBillAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-2">
      <input type="hidden" name="billId" value={billId} />
      <label className={LABEL}>
        Note (needed to reject)
        <input name="note" maxLength={500} className={INPUT} />
      </label>
      <div className="flex flex-wrap gap-2">
        {canApprove ? (
          <SubmitButton name="decision" value="approve" pendingLabel="Saving…">
            Approve for payment
          </SubmitButton>
        ) : null}
        <SubmitButton name="decision" value="reject" pendingLabel="Saving…" variant="outline">
          Reject
        </SubmitButton>
      </div>
      <Said state={state} />
    </form>
  );
}

export function BillFileForm({
  rows,
}: {
  rows: { id: string; label: string; note: string; amount: string; blocked: string | null }[];
}) {
  const [state, action] = useActionState(billFileMakeAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-xl flex-col gap-3">
      {rows.map((r) => (
        <div key={r.id} className="flex flex-col gap-1 border-b border-line pb-3">
          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
            <input
              type="checkbox"
              name="billId"
              value={r.id}
              defaultChecked={!r.blocked}
              disabled={Boolean(r.blocked)}
              className="size-[18px] shrink-0 accent-foreground"
            />
            <span>{r.label}</span>
          </label>
          {r.note ? <p className="m-0 text-sm">{r.note}</p> : null}
          {r.blocked ? (
            <p className="m-0 text-sm font-semibold">{r.blocked}</p>
          ) : (
            <label className={LABEL}>
              Pay now (₦)
              <input
                name={`amount:${r.id}`}
                inputMode="decimal"
                defaultValue={r.amount}
                className={INPUT}
              />
            </label>
          )}
        </div>
      ))}
      <SubmitButton pendingLabel="Making the file…">Make the bank file</SubmitButton>
      <Said state={state} />
    </form>
  );
}

export function BillDownloadForm({ batchId, paid }: { batchId: string; paid?: boolean }) {
  const [state, action] = useActionState(billBatchDownloadAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-2">
      <input type="hidden" name="batchId" value={batchId} />
      {paid ? (
        <label className={LABEL}>
          Why you need it again (never upload it to the bank again)
          <input name="reason" required maxLength={500} className={INPUT} />
        </label>
      ) : null}
      <SubmitButton pendingLabel="Opening…" variant="outline">
        Get the bank file
      </SubmitButton>
      {state?.url ? (
        <a className="inline-flex min-h-11 items-center text-sm underline" href={state.url}>
          Download (link lasts a minute)
        </a>
      ) : null}
      {state && !state.ok ? <Said state={state} /> : null}
    </form>
  );
}

export function BillBatchForms({
  batchId,
  downloaded,
  today,
}: {
  batchId: string;
  downloaded: boolean;
  today: string;
}) {
  const [paid, paidAction] = useActionState(billBatchPaidAction, null);
  const [voided, voidAction] = useActionState(billBatchVoidAction, null);
  return (
    <div className="flex max-w-md flex-col gap-3">
      <BillDownloadForm batchId={batchId} />
      {downloaded ? null : (
        <p className="m-0 text-sm">Download the file before you can mark it paid.</p>
      )}
      <form action={paidAction} onReset={keepForm(paid)} className="flex flex-col gap-2">
        <input type="hidden" name="batchId" value={batchId} />
        <label className={LABEL}>
          Date the bank paid it
          <input type="date" name="paidOn" required defaultValue={today} className={INPUT} />
        </label>
        <SubmitButton pendingLabel="Saving…">Mark as paid</SubmitButton>
        <Said state={paid} />
      </form>
      <details>
        <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
          Void this file
        </summary>
        <form action={voidAction} onReset={keepForm(voided)} className="flex flex-col gap-2">
          <input type="hidden" name="batchId" value={batchId} />
          <label className={LABEL}>
            Why
            <input name="reason" required maxLength={500} className={INPUT} />
          </label>
          {downloaded ? (
            <label className={CHECK}>
              <input type="checkbox" name="notUploaded" className="size-[18px] accent-foreground" />
              This file was not uploaded to the bank
            </label>
          ) : null}
          <SubmitButton pendingLabel="Saving…" variant="outline">
            Void the file
          </SubmitButton>
          <Said state={voided} />
        </form>
      </details>
    </div>
  );
}

export function BounceForm({ paymentId }: { paymentId: string }) {
  const [state, action] = useActionState(billBounceAction, null);
  return (
    <details>
      <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
        The bank didn&apos;t pay this
      </summary>
      <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-2">
        <input type="hidden" name="paymentId" value={paymentId} />
        <label className={LABEL}>
          What happened
          <input name="reason" required maxLength={500} className={INPUT} />
        </label>
        <SubmitButton pendingLabel="Saving…" variant="outline">
          Save
        </SubmitButton>
        <Said state={state} />
      </form>
    </details>
  );
}
