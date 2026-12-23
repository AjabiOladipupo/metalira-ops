"use client";

import { useSay } from "@/components/words";
import { useRouter } from "next/navigation";
import { useActionState, useState, useTransition } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { PAYROLL_LINK_SECONDS, checkChosenReceipt, RECEIPT_ACCEPT } from "@/lib/payroll/receipts";
import { createBrowserSupabase } from "@/lib/supabase/client";
import type { CapabilityPreview } from "@/server/capabilities/types";
import {
  declareReliefAction,
  importOpeningBalancesAction,
  recordOpeningBalanceAction,
  recordReliefProofAction,
  reliefProofLinkAction,
  setItfTurnoverAction,
  setPayExclusionAction,
  setPaySettlementAction,
  setRotationClauseAction,
  setAnnualWorkingDaysAction,
  setNhfNumberAction,
  startReliefProofAction,
  verifyReliefAction,
  type TaxFormState,
} from "@/server/payroll/tax-records-actions";
import { keepForm, useFormKey } from "@/lib/keep-form";

/**
 * Payroll tax records on screen (slice 5.9a): the worker's opening balance, reliefs with their
 * proofs and verification, the NHF number, and on Settings > Payroll rules the ITF turnover
 * switch and the opening-balance import. Money writes preview first; the second press confirms.
 * Proof files go straight to the private store through a one-path upload token, then the server
 * checks them.
 */

const GRID = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] items-start gap-4";
const RELIEF_PROOFS_BUCKET = "payroll-relief-proofs";

function PreviewCard({ preview }: { preview: CapabilityPreview }) {
  return (
    <div
      data-testid="tax-record-preview"
      className="flex flex-col gap-3 rounded-xl border border-foreground bg-surface p-4"
    >
      <p className="m-0 text-sm font-semibold">{preview.summary}</p>
      {preview.changes.length > 0 ? (
        <dl className="m-0 grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-1.5 text-sm">
          {preview.changes.map((c) => (
            <div key={c.label} className="contents">
              <dt className="text-fg-muted">{c.label}</dt>
              <dd className="m-0 text-right break-words tabular-nums">
                {c.before !== undefined ? (
                  <span className="text-fg-muted">{c.before} → </span>
                ) : null}
                {c.after}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {preview.mustTick ? (
        // Ticking it confirms the preview on screen, so it never sends the form back to previewing.
        <label className="flex items-start gap-2.5 text-sm" onChange={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            name={preview.mustTick.name}
            required
            className="mt-0.5 size-[18px] shrink-0 accent-foreground"
          />
          <span>{preview.mustTick.label}</span>
        </label>
      ) : null}
    </div>
  );
}

type Action = (prev: TaxFormState, formData: FormData) => Promise<TaxFormState>;

/**
 * A form that previews on the first press and saves on the second. Editing after the preview
 * goes back to previewing.
 */
function PreviewSaveForm({
  action,
  label,
  hidden,
  children,
  previewLabel,
  saveLabel,
}: {
  action: Action;
  label: string;
  hidden: Record<string, string>;
  children: (state: TaxFormState) => React.ReactNode;
  previewLabel: string;
  saveLabel: string;
}) {
  const [state, formAction] = useActionState<TaxFormState, FormData>(action, null);
  const [editedAfter, setEditedAfter] = useState<TaxFormState>(null);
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
        {children(state)}
      </div>
      {confirming && preview ? <PreviewCard preview={preview} /> : null}
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      {state?.ok && state.message ? (
        <p role="status" className="m-0 text-sm font-medium">
          {state.message}
        </p>
      ) : null}
      <SubmitButton pendingLabel="Working…" className="sm:w-auto sm:self-start sm:px-5">
        {confirming ? saveLabel : previewLabel}
      </SubmitButton>
    </form>
  );
}

const err = (state: TaxFormState, name: string) =>
  state && !state.ok ? state.fieldErrors?.[name] : undefined;
const val = (state: TaxFormState, name: string, fallback = "") => state?.values?.[name] ?? fallback;

export interface OpeningDefaults {
  id: string | null;
  asOfMonth: string;
  gross: string;
  chargeable: string;
  paye: string;
  pension: string;
}

/** "Record opening balance" (or correct the one in force). */
export function OpeningBalanceForm({
  workerId,
  taxYear,
  current,
}: {
  workerId: string;
  taxYear: number;
  current: OpeningDefaults;
}) {
  return (
    <PreviewSaveForm
      action={recordOpeningBalanceAction}
      label="Opening balance"
      hidden={{ workerId, taxYear: String(taxYear), supersedesId: current.id ?? "" }}
      previewLabel={current.id ? "Check the correction" : "Check the opening balance"}
      saveLabel="Confirm and save"
    >
      {(state) => (
        <>
          <div className={GRID}>
            <Field
              label="Covers to the end of"
              name="asOfMonth"
              type="month"
              required
              min={`${taxYear}-01`}
              max={`${taxYear}-12`}
              defaultValue={val(state, "asOfMonth", current.asOfMonth)}
              error={err(state, "asOfMonth")}
            />
            <Field
              label="Gross pay to date (₦)"
              name="gross"
              inputMode="decimal"
              required
              defaultValue={val(state, "gross", current.gross)}
              error={err(state, "gross")}
            />
            <Field
              label="Chargeable pay to date (₦)"
              name="chargeable"
              inputMode="decimal"
              required
              hint="Taxable pay less pension and NHF"
              defaultValue={val(state, "chargeable", current.chargeable)}
              error={err(state, "chargeable")}
            />
            <Field
              label="PAYE withheld to date (₦)"
              name="paye"
              inputMode="decimal"
              required
              defaultValue={val(state, "paye", current.paye)}
              error={err(state, "paye")}
            />
            <Field
              label="Pension to date (₦)"
              name="pension"
              inputMode="decimal"
              required
              defaultValue={val(state, "pension", current.pension)}
              error={err(state, "pension")}
            />
          </div>
          <Field
            label="Reason"
            name="reason"
            required
            maxLength={500}
            placeholder="From the previous payroll provider's year-to-date report"
            defaultValue={val(state, "reason")}
            error={err(state, "reason")}
          />
        </>
      )}
    </PreviewSaveForm>
  );
}

const RELIEF_OPTIONS = [
  { value: "rent", label: "Rent (annual rent)" },
  { value: "nhis", label: "NHIS or NHIA contributions" },
  { value: "life_assurance", label: "Life assurance or deferred annuity premiums" },
] as const;

/** "Declare a relief", or correct the one in force for its kind. */
export function DeclareReliefForm({
  workerId,
  taxYear,
  current,
}: {
  workerId: string;
  taxYear: number;
  /** The declaration in force per kind, to supersede. */
  current: Partial<Record<string, string>>;
}) {
  const say = useSay();
  const [kind, setKind] = useState("rent");
  return (
    <PreviewSaveForm
      action={declareReliefAction}
      label="Declare a relief"
      hidden={{ workerId, taxYear: String(taxYear), supersedesId: current[kind] ?? "" }}
      previewLabel="Check the relief"
      saveLabel="Confirm and save"
    >
      {(state) => (
        <>
          <div className={GRID}>
            <SelectField
              label="Relief"
              name="kind"
              options={RELIEF_OPTIONS}
              value={kind}
              onChange={(e) => setKind(e.target.value)}
              error={err(state, "kind")}
            />
            <Field
              label={kind === "rent" ? "Annual rent (₦)" : "Yearly amount (₦)"}
              name="amount"
              inputMode="decimal"
              required
              defaultValue={val(state, "amount")}
              error={err(state, "amount")}
            />
          </div>
          <Field
            label="Reason"
            name="reason"
            required
            maxLength={500}
            placeholder={say("Declared by the {worker} for this tax year")}
            defaultValue={val(state, "reason")}
            error={err(state, "reason")}
          />
          {current[kind] ? (
            <p className="m-0 text-[13px] text-fg-muted">
              This replaces the one on file for this relief; it counts again once its proof is
              verified.
            </p>
          ) : null}
        </>
      )}
    </PreviewSaveForm>
  );
}

/** "Verify" or "Reject" a relief's proof. */
export function VerifyReliefForm({
  declarationId,
  workerId,
}: {
  declarationId: string;
  workerId: string;
}) {
  return (
    <PreviewSaveForm
      action={verifyReliefAction}
      label="Verify the proof"
      hidden={{ declarationId, workerId }}
      previewLabel="Check the decision"
      saveLabel="Confirm"
    >
      {(state) => (
        <div className={GRID}>
          <SelectField
            label="Decision"
            name="decision"
            options={[
              { value: "verified", label: "Proof checked: verify" },
              { value: "rejected", label: "Proof not good enough: reject" },
            ]}
            defaultValue={val(state, "decision", "verified")}
            error={err(state, "decision")}
          />
          <Field
            label="Note (needed to reject)"
            name="note"
            maxLength={500}
            defaultValue={val(state, "note")}
            error={err(state, "note")}
          />
        </div>
      )}
    </PreviewSaveForm>
  );
}

const DOCUMENT_OPTIONS = {
  rent: [
    { value: "tenancy_agreement", label: "Tenancy agreement" },
    { value: "rent_receipt", label: "Rent receipt" },
    { value: "payment_record", label: "Payment record" },
    { value: "other", label: "Other proof" },
  ],
  nhis: [
    { value: "contribution_statement", label: "Contribution statement" },
    { value: "payment_record", label: "Payment record" },
    { value: "other", label: "Other proof" },
  ],
  life_assurance: [
    { value: "policy_document", label: "Policy document" },
    { value: "premium_receipt", label: "Premium receipt" },
    { value: "payment_record", label: "Payment record" },
    { value: "other", label: "Other proof" },
  ],
} as const;

/** "Add proof": a PDF, PNG or JPEG of 10 MB or less, checked by the server. */
export function ProofUploadForm({
  declarationId,
  workerId,
  kind,
}: {
  declarationId: string;
  workerId: string;
  kind: "rent" | "nhis" | "life_assurance";
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(form: HTMLFormElement) {
    const data = new FormData(form);
    const file = data.get("file");
    const documentKind = String(data.get("documentKind") ?? "");
    setError(null);
    if (!(file instanceof File) || file.size === 0 || !file.name) {
      setError("Choose the file.");
      return;
    }
    const chosen = checkChosenReceipt(file);
    if (!chosen.ok) {
      setError(chosen.message);
      return;
    }
    setBusy(true);
    setStatus("Uploading the file…");
    const started = await startReliefProofAction({
      declarationId,
      documentKind,
      fileName: file.name,
      size: file.size,
    });
    if (!started.ok) {
      setBusy(false);
      setStatus(null);
      setError(started.message);
      return;
    }
    const { error: uploadError } = await createBrowserSupabase()
      .storage.from(RELIEF_PROOFS_BUCKET)
      .uploadToSignedUrl(started.path, started.token, file, { contentType: started.contentType });
    if (uploadError) {
      setBusy(false);
      setStatus(null);
      setError("The upload didn't finish. Check your connection and try again.");
      return;
    }
    setStatus("Checking the file…");
    const recorded = await recordReliefProofAction({
      declarationId,
      documentKind,
      proofId: started.proofId,
      fileExt: started.fileExt,
      workerId,
    });
    setBusy(false);
    if (!recorded.ok) {
      setStatus(null);
      setError(recorded.message);
      return;
    }
    form.reset();
    setStatus("Proof added. Verify it when you've checked it.");
    startTransition(() => router.refresh());
  }

  return (
    <form
      noValidate
      aria-label="Add proof"
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) void submit(event.currentTarget);
      }}
    >
      <div className={GRID}>
        <SelectField label="What it is" name="documentKind" options={DOCUMENT_OPTIONS[kind]} />
        <Field
          label="File"
          name="file"
          type="file"
          accept={RECEIPT_ACCEPT}
          hint="PDF, PNG or JPEG, 10 MB or less"
        />
      </div>
      <FormAlert message={error ?? undefined} />
      {status ? (
        <p role="status" className="m-0 text-sm font-medium">
          {status}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={busy}
        className="inline-flex h-11 cursor-pointer items-center justify-center rounded-lg border border-line bg-background px-5 text-sm font-semibold disabled:opacity-60 sm:self-start"
      >
        {busy ? "Working…" : "Add proof"}
      </button>
    </form>
  );
}

/** "Open": a link that works for 60 seconds, made on the server and audited. */
export function ProofLinkButton({ proofId, label }: { proofId: string; label: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col gap-1">
      <button
        type="button"
        disabled={busy}
        title={`Opens for ${PAYROLL_LINK_SECONDS} seconds`}
        className="cursor-pointer self-start border-0 bg-transparent p-0 text-sm font-semibold text-signal underline-offset-2 hover:underline disabled:opacity-60"
        onClick={async () => {
          setBusy(true);
          setMessage(null);
          const result = await reliefProofLinkAction({ proofId });
          setBusy(false);
          if (!result.ok) setMessage(result.message);
          else window.location.assign(result.url);
        }}
      >
        {busy ? "Opening…" : label}
      </button>
      {message ? (
        <span role="alert" className="text-xs font-medium">
          {message}
        </span>
      ) : null}
    </span>
  );
}

/**
 * "NHF number": set or remove; the number is never shown back in full. A money write (slice 5.10):
 * the first press previews, the second saves. The number is held in this component's state, never
 * sent back by the server, and cleared once saved.
 */
export function NhfNumberForm({ workerId, onFile }: { workerId: string; onFile: boolean }) {
  const [number, setNumber] = useState("");
  return (
    <PreviewSaveForm
      action={async (prev, formData) => {
        const next = await setNhfNumberAction(prev, formData);
        if (next?.ok && next.message) setNumber("");
        return next;
      }}
      label="NHF number"
      hidden={{ workerId }}
      previewLabel={onFile ? "Check the change" : "Check the NHF number"}
      saveLabel="Confirm and save"
    >
      {(state) => (
        <div className={GRID}>
          <Field
            label={onFile ? "New NHF number (leave empty to remove)" : "NHF number"}
            name="nhfNumber"
            autoComplete="off"
            maxLength={20}
            value={number}
            onChange={(e) => setNumber(e.target.value)}
            error={err(state, "nhfNumber")}
          />
          <Field
            label="Reason"
            name="reason"
            required
            maxLength={500}
            defaultValue={val(state, "reason")}
            error={err(state, "reason")}
          />
        </div>
      )}
    </PreviewSaveForm>
  );
}

/** Settings > Payroll rules: the company's ITF turnover switch. */
export function ItfTurnoverForm({ value, today }: { value: boolean; today: string }) {
  const say = useSay();
  return (
    <PreviewSaveForm
      action={setItfTurnoverAction}
      label="ITF turnover"
      hidden={{}}
      previewLabel="Check the change"
      saveLabel="Confirm and save"
    >
      {(state) => (
        <>
          <SelectField
            label="Turnover"
            name="value"
            options={[
              { value: "false", label: say("Under ₦50 million: ITF from 5 {employees}") },
              { value: "true", label: "₦50 million or more: ITF whatever the headcount" },
            ]}
            defaultValue={val(state, "value", value ? "true" : "false")}
            error={err(state, "value")}
          />
          <Field
            label="From"
            name="effectiveFrom"
            type="date"
            required
            hint="Runs paid from this date use it; earlier runs keep the value they had."
            defaultValue={val(state, "effectiveFrom", today)}
            error={err(state, "effectiveFrom")}
          />
          <Field
            label="Reason"
            name="reason"
            required
            maxLength={500}
            placeholder="Audited accounts for 2025"
            defaultValue={val(state, "reason")}
            error={err(state, "reason")}
          />
        </>
      )}
    </PreviewSaveForm>
  );
}

/**
 * Settings > Payroll rules: the rotation deduction clause (slice L2.19, employment lawyer 4 Dec
 * 2026). The owner or HR confirms the statement from a date, or withdraws it.
 */
export function RotationClauseForm({
  confirmed,
  statement,
  today,
}: {
  confirmed: boolean;
  statement: string;
  today: string;
}) {
  return (
    <PreviewSaveForm
      action={setRotationClauseAction}
      label="Rotation deduction clause"
      hidden={{}}
      previewLabel="Check the change"
      saveLabel="Confirm and save"
    >
      {(state) => (
        <>
          <SelectField
            label="Contract clause"
            name="confirmed"
            options={[
              { value: "true", label: `Confirmed: "${statement}"` },
              { value: "false", label: "Not confirmed: deduct nothing, show a warning" },
            ]}
            defaultValue={val(state, "confirmed", confirmed ? "true" : "false")}
            error={err(state, "confirmed")}
          />
          <Field
            label="From"
            name="effectiveFrom"
            type="date"
            required
            hint="A pay cycle (20th to 19th) uses what is in force on its first day."
            defaultValue={val(state, "effectiveFrom", today)}
            error={err(state, "effectiveFrom")}
          />
        </>
      )}
    </PreviewSaveForm>
  );
}

/**
 * Settings > Payroll rules: the annual working days pay in lieu of untaken leave is worked out on
 * (slice LW.1, employment lawyer 4 Dec 2026). The owner or HR sets them from today or later.
 */
export function AnnualWorkingDaysForm({ days, today }: { days: number; today: string }) {
  const say = useSay();
  return (
    <PreviewSaveForm
      action={setAnnualWorkingDaysAction}
      label="Annual working days"
      hidden={{}}
      previewLabel="Check the change"
      saveLabel="Confirm and save"
    >
      {(state) => (
        <>
          <Field
            label="Annual working days"
            name="days"
            type="number"
            inputMode="numeric"
            min={200}
            max={366}
            required
            hint="260 is 5 days a week for 52 weeks."
            defaultValue={val(state, "days", String(days))}
            error={err(state, "days")}
          />
          <Field
            label="From"
            name="effectiveFrom"
            type="date"
            required
            min={today}
            hint={say("A final pay uses the days in force on the {worker}'s last day.")}
            defaultValue={val(state, "effectiveFrom", today)}
            error={err(state, "effectiveFrom")}
          />
        </>
      )}
    </PreviewSaveForm>
  );
}

/** Settings > Payroll rules: import opening balances at go-live from pasted rows. */
export function ImportOpeningForm({ taxYear }: { taxYear: number }) {
  const say = useSay();
  return (
    <PreviewSaveForm
      action={importOpeningBalancesAction}
      label="Import opening balances"
      hidden={{ taxYear: String(taxYear) }}
      previewLabel="Check the import"
      saveLabel="Confirm and import"
    >
      {(state) => (
        <>
          <Field
            label="Covers to the end of"
            name="asOfMonth"
            type="month"
            required
            min={`${taxYear}-01`}
            max={`${taxYear}-12`}
            defaultValue={val(state, "asOfMonth")}
            error={err(state, "asOfMonth")}
            className="sm:max-w-xs"
          />
          <div className="flex flex-col gap-1.5">
            <label htmlFor="opening-rows" className="text-[13px] font-medium">
              {say("Rows: staff ID, gross, chargeable pay, PAYE, pension (₦, one {worker} a line)")}
            </label>
            <textarea
              id="opening-rows"
              name="rows"
              required
              rows={6}
              spellCheck={false}
              placeholder={
                "MLS-0001, 1080000, 993600, 50940, 86400\nMLS-0002, 1215000, 1117800, 77670, 97200"
              }
              defaultValue={val(state, "rows")}
              aria-invalid={err(state, "rows") ? true : undefined}
              className="w-full min-w-0 rounded-lg border border-line bg-background px-3 py-2 font-mono text-[13px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal aria-invalid:border-foreground"
            />
            {err(state, "rows") ? (
              <p className="m-0 text-xs font-medium">{err(state, "rows")}</p>
            ) : null}
          </div>
          <Field
            label="Reason"
            name="reason"
            required
            maxLength={500}
            placeholder="Year to date from the previous payroll provider"
            defaultValue={val(state, "reason")}
            error={err(state, "reason")}
          />
        </>
      )}
    </PreviewSaveForm>
  );
}

/**
 * A person's page: "Not paid through Metalira" from a pay cycle, or paid here again (slice 12.4).
 * The preview shows any approved days, leave or earlier pay the change leaves for the company to
 * settle itself.
 */
export function PayExclusionForm({
  workerId,
  excluded,
  cycles,
  defaultCycle,
}: {
  workerId: string;
  /** What the change says: true stops pay here, false starts it again. */
  excluded: boolean;
  cycles: { value: string; label: string }[];
  defaultCycle: string;
}) {
  return (
    <PreviewSaveForm
      action={setPayExclusionAction}
      label={excluded ? "Not paid through Metalira" : "Paid here again"}
      hidden={{ workerId, excluded: String(excluded) }}
      previewLabel={excluded ? "Check: not paid here" : "Check: paid here again"}
      saveLabel="Confirm and save"
    >
      {(state) => (
        <div className={GRID}>
          <SelectField
            label="From the pay cycle"
            name="effectiveFrom"
            options={cycles}
            defaultValue={val(state, "effectiveFrom", defaultCycle)}
            error={err(state, "effectiveFrom")}
          />
          <Field
            label="Reason"
            name="reason"
            required
            maxLength={300}
            hint={
              excluded
                ? "For example, a volunteer, or paid by the head office. Shown on every pay run."
                : "For example, moved to this company's payroll."
            }
            defaultValue={val(state, "reason")}
            error={err(state, "reason")}
          />
        </div>
      )}
    </PreviewSaveForm>
  );
}

/** A person's page: a returned pay cycle, or days owed here, settled outside Metalira (12.4). */
export function SettleOutsideForm({
  workerId,
  cycles,
  owed,
}: {
  workerId: string;
  /** Returned cycles nothing has paid yet, by the run that left them out. Empty: owed days. */
  cycles: { value: string; label: string }[];
  /** The days owed here, oldest first, with their dates in words. */
  owed: { value: string; label: string }[];
}) {
  const ofDays = owed.length > 0;
  return (
    <PreviewSaveForm
      action={setPaySettlementAction}
      label={ofDays ? "Owed days settled outside" : "Pay cycle settled outside"}
      hidden={{ workerId }}
      previewLabel="Check: settled outside"
      saveLabel="Confirm and save"
    >
      {(state) => (
        <div className="flex flex-col gap-4">
          {ofDays ? (
            <OwedDays owed={owed} ticked={val(state, "days", "")} />
          ) : (
            <SelectField
              label="Pay cycle"
              name="runId"
              options={cycles}
              defaultValue={val(state, "runId", cycles[0]?.value ?? "")}
              error={err(state, "runId")}
            />
          )}
          <SettlementReason state={state} hint="For example, paid by bank transfer on 3 Dec." />
        </div>
      )}
    </PreviewSaveForm>
  );
}

/** Undoes one "settled outside" record. */
export function UndoSettlementForm({ workerId, undoes }: { workerId: string; undoes: string }) {
  return (
    <PreviewSaveForm
      action={setPaySettlementAction}
      label="Undo settled outside"
      hidden={{ workerId, undoes }}
      previewLabel="Check: undo"
      saveLabel="Confirm and undo"
    >
      {(state) => <SettlementReason state={state} hint="For example, recorded by mistake." />}
    </PreviewSaveForm>
  );
}

function SettlementReason({ state, hint }: { state: TaxFormState; hint: string }) {
  return (
    <Field
      label="Reason"
      name="reason"
      required
      maxLength={300}
      hint={`${hint} Whoever approves the next run sees it.`}
      defaultValue={val(state, "reason")}
      error={err(state, "reason")}
    />
  );
}

function OwedDays({ owed, ticked }: { owed: { value: string; label: string }[]; ticked: string }) {
  const [chosen, setChosen] = useState(() => new Set(ticked.split(",")));
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
      <legend className="mb-1 text-[13px] font-medium">Tick each day you paid outside</legend>
      <input
        type="hidden"
        name="days"
        value={owed
          .filter((d) => chosen.has(d.value))
          .map((d) => d.value)
          .join(",")}
      />
      <div className="flex max-h-60 flex-col gap-1.5 overflow-y-auto">
        {owed.map((d) => (
          <label key={d.value} className="flex items-center gap-2.5 text-sm">
            <input
              data-kept
              type="checkbox"
              checked={chosen.has(d.value)}
              onChange={(e) => {
                const next = new Set(chosen);
                if (e.currentTarget.checked) next.add(d.value);
                else next.delete(d.value);
                setChosen(next);
              }}
              className="size-[18px] shrink-0 accent-foreground"
            />
            {d.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
