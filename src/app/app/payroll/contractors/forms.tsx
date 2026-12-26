"use client";

import { useActionState, useState } from "react";

import { BankPicker } from "@/components/bank-account-fields";
import { FormAlert, SubmitButton } from "@/components/form";
import { NIGERIAN_STATES } from "@/lib/company";
import {
  CONTRACTOR_KIND_LABELS,
  CONTRACTOR_SERVICES,
  GOODS_HINT,
  SERVICE_LABELS,
} from "@/lib/contractors";
import { keepForm } from "@/lib/keep-form";
import {
  contractorAccountAction,
  contractorAccountDecisionAction,
  contractorAction,
  contractorBounceAction,
  contractorDownloadAction,
  contractorPaidAction,
  contractorPaymentAction,
  contractorPaymentDecisionAction,
  contractorsSwitchAction,
  contractorVoidAction,
  type ContractorActionState,
} from "@/server/payroll/contractor-actions";

const INPUT = "h-11 w-full rounded-lg border border-line bg-background px-3 text-base";
const LABEL = "flex flex-col gap-1 text-sm font-medium";
const CHECK = "flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium";

function Said({ state }: { state: ContractorActionState }) {
  return state?.ok ? (
    <p role="status" className="m-0 text-sm font-medium">
      {state.message}
    </p>
  ) : (
    <FormAlert message={state?.message} />
  );
}

export function ContractorsSwitchForm({ enabled }: { enabled: boolean }) {
  const [state, action] = useActionState(contractorsSwitchAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-3">
      <input type="hidden" name="enabled" value={enabled ? "off" : "on"} />
      <p className="m-0 text-sm">
        {enabled ? "Contractor payments are on." : "Contractor payments are off."}
      </p>
      <SubmitButton pendingLabel="Saving…" variant={enabled ? "outline" : undefined}>
        {enabled ? "Switch contractor payments off" : "Switch contractor payments on"}
      </SubmitButton>
      <Said state={state} />
    </form>
  );
}

export function ContractorForm({
  contractor,
}: {
  contractor?: {
    id: string;
    name: string;
    kind: string;
    resident: boolean;
    residence_state: string | null;
    tin: string | null;
    archived_at: string | null;
  };
}) {
  const [state, action] = useActionState(contractorAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-3">
      <input type="hidden" name="contractorId" value={contractor?.id ?? ""} />
      <label className={LABEL}>
        Name
        <input
          name="name"
          required
          maxLength={100}
          defaultValue={contractor?.name}
          className={INPUT}
        />
      </label>
      <label className={LABEL}>
        Kind of contractor (sets who gets the tax)
        <select name="kind" defaultValue={contractor?.kind ?? "individual"} className={INPUT}>
          <option value="individual">{CONTRACTOR_KIND_LABELS.individual}</option>
          <option value="company">{CONTRACTOR_KIND_LABELS.company}</option>
        </select>
      </label>
      <label className={LABEL}>
        Resident in Nigeria?
        <select
          name="resident"
          defaultValue={contractor && !contractor.resident ? "no" : "yes"}
          className={INPUT}
        >
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </select>
      </label>
      <label className={LABEL}>
        State they live or are based in (needed unless a limited company or non-resident)
        <select name="state" defaultValue={contractor?.residence_state ?? ""} className={INPUT}>
          <option value="">Not set</option>
          {NIGERIAN_STATES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </label>
      <label className={LABEL}>
        TIN (the tax rate doubles without one)
        <input name="tin" maxLength={20} defaultValue={contractor?.tin ?? ""} className={INPUT} />
      </label>
      {contractor ? (
        <label className={CHECK}>
          <input
            type="checkbox"
            name="archived"
            defaultChecked={Boolean(contractor.archived_at)}
            className="size-[18px] accent-foreground"
          />
          Archived: no new payments
        </label>
      ) : null}
      <SubmitButton pendingLabel="Saving…">
        {contractor ? "Save contractor" : "Add contractor"}
      </SubmitButton>
      <Said state={state} />
    </form>
  );
}

export function AccountForm({ contractorId }: { contractorId: string }) {
  const [state, action] = useActionState(contractorAccountAction, null);
  const [bankCode, setBankCode] = useState("");
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-3">
      <input type="hidden" name="contractorId" value={contractorId} />
      <BankPicker label="Bank" name="bankCode" value={bankCode} onChange={setBankCode} />
      <label className={LABEL}>
        Account number
        <input
          name="accountNumber"
          required
          inputMode="numeric"
          autoComplete="off"
          placeholder="10 digits"
          className={INPUT}
        />
      </label>
      <label className={LABEL}>
        Account name
        <input name="accountName" required maxLength={100} className={INPUT} />
      </label>
      <label className={LABEL}>
        Note (optional)
        <input name="reason" maxLength={500} className={INPUT} />
      </label>
      <SubmitButton pendingLabel="Saving…">Send for approval</SubmitButton>
      <Said state={state} />
    </form>
  );
}

export function PaymentForm({
  contractors,
  today,
}: {
  contractors: { id: string; name: string }[];
  today: string;
}) {
  const [state, action] = useActionState(contractorPaymentAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-3">
      <label className={LABEL}>
        Contractor
        <select name="contractorId" required defaultValue="" className={INPUT}>
          <option value="" disabled>
            Choose
          </option>
          {contractors.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <label className={LABEL}>
        What it is for
        <input name="description" required maxLength={200} className={INPUT} />
      </label>
      <label className={LABEL}>
        Kind of work (sets the tax rate)
        <select
          name="service"
          required
          defaultValue=""
          aria-describedby="goods-hint"
          className={INPUT}
        >
          <option value="" disabled>
            Choose
          </option>
          {CONTRACTOR_SERVICES.map((s) => (
            <option key={s} value={s}>
              {SERVICE_LABELS[s]}
            </option>
          ))}
        </select>
      </label>
      <p id="goods-hint" className="m-0 text-xs text-fg-muted">
        {GOODS_HINT}
      </p>
      <label className={LABEL}>
        Amount before VAT, after any discount (₦)
        <input name="gross" required inputMode="decimal" className={INPUT} />
      </label>
      <label className={LABEL}>
        VAT on their invoice (₦, leave blank if none)
        <input name="vat" inputMode="decimal" className={INPUT} />
      </label>
      <label className={LABEL}>
        Payment date
        <input type="date" name="payOn" required defaultValue={today} className={INPUT} />
      </label>
      <SubmitButton pendingLabel="Saving…">Send for approval</SubmitButton>
      <Said state={state} />
    </form>
  );
}

function Decide({
  action: serverAction,
  idName,
  id,
  buttons,
}: {
  action: (prev: ContractorActionState, form: FormData) => Promise<ContractorActionState>;
  idName: string;
  id: string;
  buttons: { decision: string; label: string }[];
}) {
  const [state, action] = useActionState(serverAction, null);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {buttons.map((b) => (
          <form key={b.decision} action={action} onReset={keepForm(state)}>
            <input type="hidden" name={idName} value={id} />
            <input type="hidden" name="decision" value={b.decision} />
            <SubmitButton
              pendingLabel="Saving…"
              variant={b.decision === "approve" ? undefined : "outline"}
            >
              {b.label}
            </SubmitButton>
          </form>
        ))}
      </div>
      <Said state={state} />
    </div>
  );
}

export const AccountDecision = ({
  id,
  buttons,
}: {
  id: string;
  buttons: { decision: string; label: string }[];
}) => (
  <Decide action={contractorAccountDecisionAction} idName="changeId" id={id} buttons={buttons} />
);

export const PaymentDecision = ({
  id,
  buttons,
}: {
  id: string;
  buttons: { decision: string; label: string }[];
}) => (
  <Decide action={contractorPaymentDecisionAction} idName="paymentId" id={id} buttons={buttons} />
);

export function BounceForm({ paymentId }: { paymentId: string }) {
  const [state, action] = useActionState(contractorBounceAction, null);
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
          Record it
        </SubmitButton>
        <Said state={state} />
      </form>
    </details>
  );
}

export function DownloadForm({ batchId, paid }: { batchId: string; paid?: boolean }) {
  const [download, downloadAction] = useActionState(contractorDownloadAction, null);
  return (
    <form action={downloadAction} onReset={keepForm(download)} className="flex flex-col gap-2">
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
      {download?.url ? (
        <a className="inline-flex min-h-11 items-center text-sm underline" href={download.url}>
          Download (link lasts a minute)
        </a>
      ) : null}
      {download && !download.ok ? <Said state={download} /> : null}
    </form>
  );
}

export function BatchForms({
  batchId,
  downloaded,
  today,
}: {
  batchId: string;
  downloaded: boolean;
  today: string;
}) {
  const [paid, paidAction] = useActionState(contractorPaidAction, null);
  const [voided, voidAction] = useActionState(contractorVoidAction, null);
  return (
    <div className="flex max-w-md flex-col gap-3">
      <DownloadForm batchId={batchId} />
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
