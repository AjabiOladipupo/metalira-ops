"use client";

import { useSay } from "@/components/words";
import { useRouter } from "next/navigation";
import { useActionState, useState, useTransition } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import { DOCUMENT_ACCEPT, DOCUMENT_TYPE_HINT, checkChosenFile } from "@/lib/contract-documents";
import { keepForm } from "@/lib/keep-form";
import { formatNaira, toKobo } from "@/lib/money";
import { SET_OFF_KINDS, SET_OFF_KIND_LABELS, type SetOffKind } from "@/lib/payroll/set-off";
import { createBrowserSupabase } from "@/lib/supabase/client";
import type { RunFormState } from "@/server/payroll/run-actions";
import {
  addFinalSetOffAction,
  addSetOffAgreementAction,
  setOffScanLinkAction,
  startSetOffUploadAction,
  voidSetOffAgreementAction,
} from "@/server/payroll/set-off-actions";

import { TwoStepForm, valueOf } from "./run-forms";

const BUCKET = "set-off-agreements";
const GRID = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] items-start gap-4";

/** An agreement as the browser sees it. */
export interface SetOffAgreementItem {
  id: string;
  workerId: string;
  kind: SetOffKind;
  signedOn: string;
  /** A loan's or advance's recurring deduction series. */
  seriesId: string | null;
  /** "Loan · signed 3 Mar 2026 · …" */
  line: string;
  hasScan: boolean;
  voided: string | null;
}

/** A loan's or advance's instalments left, kobo as digit strings. */
export interface SetOffSeriesItem {
  seriesId: string;
  workerId: string;
  label: string;
  left: number;
  instalmentCount: number;
  instalmentKobo: string;
  amountKobo: string;
}

export interface SetOffWorker {
  id: string;
  name: string;
}

/**
 * Record a worker's signed set-off agreement (slice LW.1): the scan goes straight to the private
 * bucket at the path the server gave; the server checks it from its bytes, then records the
 * agreement as the person (owner or HR).
 */
export function SetOffAgreementForm({
  workers,
  series,
  today,
}: {
  workers: readonly SetOffWorker[];
  series: readonly SetOffSeriesItem[];
  today: string;
}) {
  const say = useSay();
  const router = useRouter();
  const [workerId, setWorkerId] = useState(workers.length === 1 ? workers[0]!.id : "");
  const [kind, setKind] = useState<SetOffKind>("loan");
  const mySeries = series.filter((s) => s.workerId === workerId);
  const [phase, setPhase] = useState<"idle" | "uploading" | "checking">("idle");
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const busy = phase !== "idle";

  async function submit(form: HTMLFormElement) {
    setError(null);
    setDone(null);
    const data = new FormData(form);
    if (!workerId) {
      setError({ message: say("Choose the {worker}."), field: "workerId" });
      return;
    }
    const file = data.get("file");
    const hasFile = file instanceof File && file.size > 0 && Boolean(file.name);
    let upload: { fileId: string; fileExt: string; fileName: string } | null = null;
    if (hasFile) {
      const chosen = checkChosenFile(file);
      if (!chosen.ok) {
        setError({ message: chosen.message, field: "file" });
        return;
      }
      setPhase("uploading");
      const started = await startSetOffUploadAction({
        workerId,
        fileName: file.name,
        size: file.size,
      });
      if (!started.ok) {
        setPhase("idle");
        setError({ message: started.message, field: "file" });
        return;
      }
      const { error: uploadError } = await createBrowserSupabase()
        .storage.from(BUCKET)
        .uploadToSignedUrl(started.path, started.token, file, {
          contentType: started.contentType,
        });
      if (uploadError) {
        setPhase("idle");
        setError({
          message: "The upload didn't finish. Check your connection and try again.",
          field: "file",
        });
        return;
      }
      upload = { fileId: started.fileId, fileExt: started.fileExt, fileName: file.name };
    }
    setPhase("checking");
    const added = await addSetOffAgreementAction({
      workerId,
      kind: String(data.get("kind") ?? ""),
      signedOn: String(data.get("signedOn") ?? ""),
      description: String(data.get("description") ?? ""),
      seriesId: String(data.get("seriesId") ?? ""),
      amount: String(data.get("amount") ?? ""),
      lateReason: String(data.get("lateReason") ?? ""),
      fileId: upload?.fileId ?? null,
      fileExt: upload?.fileExt ?? null,
      fileName: upload?.fileName ?? null,
    });
    setPhase("idle");
    if (!added.ok) {
      setError({ message: added.message });
      return;
    }
    form.reset();
    setDone("Agreement recorded");
    startTransition(() => router.refresh());
  }

  const fieldError = (name: string) => (error?.field === name ? error.message : undefined);

  return (
    <form
      noValidate
      aria-label="Record a signed agreement"
      data-testid="set-off-agreement-form"
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(event.currentTarget);
      }}
    >
      <div className={GRID}>
        <SelectField
          label={say("{Worker}")}
          name="workerId"
          required
          placeholder={say("Choose {a worker}")}
          value={workerId}
          onChange={(e) => setWorkerId(e.target.value)}
          options={workers.map((w) => ({ value: w.id, label: w.name }))}
          error={fieldError("workerId")}
        />
        <SelectField
          label="Covers"
          name="kind"
          value={kind}
          onChange={(e) => setKind(e.target.value as SetOffKind)}
          options={SET_OFF_KINDS.map((k) => ({ value: k, label: SET_OFF_KIND_LABELS[k] }))}
        />
        {kind === "property" ? (
          <Field
            label="Agreed value (₦)"
            name="amount"
            inputMode="decimal"
            required
            hint="The most that can be set off against it."
            error={fieldError("amount")}
          />
        ) : (
          <SelectField
            label="Loan or advance"
            name="seriesId"
            required
            placeholder={
              mySeries.length === 0 ? "No recurring deduction left" : "Choose the deduction"
            }
            options={mySeries.map((s) => ({
              value: s.seriesId,
              label: `${s.label}: ${s.left} of ${s.instalmentCount} left`,
            }))}
            error={fieldError("seriesId")}
          />
        )}
        <Field label="Signed on" name="signedOn" type="date" required max={today} />
        <Field
          label="What it covers"
          name="description"
          required
          maxLength={200}
          placeholder="Salary advance of March 2026; balance off final pay"
        />
        <Field
          label="Scan of the signed agreement (optional)"
          name="file"
          type="file"
          accept={DOCUMENT_ACCEPT}
          error={fieldError("file")}
          hint={DOCUMENT_TYPE_HINT}
        />
      </div>
      {kind === "property" ? null : (
        <Field
          label="Signed after the first instalment? Say why (optional)"
          name="lateReason"
          maxLength={500}
          error={fieldError("lateReason")}
        />
      )}
      <p className="m-0 text-sm text-fg-muted">
        {say(
          "By recording it you confirm the {worker} signed it. It is kept as written; void it with a reason if it was recorded in error.",
        )}
      </p>
      {error && !error.field ? <FormAlert message={error.message} /> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={busy}>
          {phase === "uploading"
            ? "Uploading…"
            : phase === "checking"
              ? "Checking…"
              : "Record the agreement"}
        </Button>
        {done ? (
          <p
            role="status"
            className="m-0 text-sm font-medium"
            data-testid="set-off-agreement-saved"
          >
            {done}
          </p>
        ) : null}
      </div>
    </form>
  );
}

/** "View scan": a 60-second link made on the server. */
export function SetOffScanButton({ agreementId }: { agreementId: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col gap-1">
      <button
        type="button"
        disabled={busy}
        className="cursor-pointer self-start border-0 bg-transparent p-0 text-sm font-semibold text-signal underline-offset-2 hover:underline disabled:opacity-60"
        onClick={async () => {
          setBusy(true);
          setMessage(null);
          const result = await setOffScanLinkAction({ agreementId });
          setBusy(false);
          if (!result.ok) setMessage(result.message);
          else window.location.assign(result.url);
        }}
      >
        {busy ? "Opening…" : "View scan"}
      </button>
      {message ? (
        <span role="alert" className="text-xs font-medium">
          {message}
        </span>
      ) : null}
    </span>
  );
}

/** Void an agreement, with the reason. */
export function VoidSetOffAgreementForm({ agreementId }: { agreementId: string }) {
  const [state, formAction] = useActionState<RunFormState, FormData>(
    voidSetOffAgreementAction,
    null,
  );
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Void the agreement"
      className="flex flex-col gap-2"
    >
      <input type="hidden" name="agreementId" value={agreementId} />
      <Field
        label="Why it is voided"
        name="reason"
        required
        maxLength={500}
        error={errors?.reason}
      />
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      <SubmitButton pendingLabel="Voiding…" className="sm:w-auto sm:self-start sm:px-5">
        Void
      </SubmitButton>
      {state?.ok ? (
        <p role="status" className="m-0 text-sm font-medium">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}

function SetOffFields({
  state,
  workers,
  agreements,
  series,
}: {
  state: RunFormState;
  workers: readonly SetOffWorker[];
  agreements: readonly SetOffAgreementItem[];
  series: readonly SetOffSeriesItem[];
}) {
  const say = useSay();
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const [workerId, setWorkerId] = useState(
    valueOf(state, "workerId", workers.length === 1 ? (workers[0]?.id ?? "") : ""),
  );
  const [seriesId, setSeriesId] = useState(valueOf(state, "seriesId", ""));
  const mySeries = series.filter((s) => s.workerId === workerId);
  const chosen = mySeries.find((s) => s.seriesId === seriesId) ?? null;
  // A loan's or advance's set-off rests on the agreement that covers that very series.
  const live = agreements.filter(
    (a) =>
      a.workerId === workerId &&
      !a.voided &&
      (chosen ? a.seriesId === chosen.seriesId : a.kind === "property"),
  );
  return (
    <>
      <div className={GRID}>
        <SelectField
          label={say("{Worker}")}
          name="workerId"
          required
          placeholder={say("Choose {a worker}")}
          value={workerId}
          onChange={(e) => {
            setWorkerId(e.target.value);
            setSeriesId("");
          }}
          options={workers.map((w) => ({ value: w.id, label: w.name }))}
          error={errors?.workerId}
        />
        <SelectField
          label="What is set off"
          name="seriesId"
          value={seriesId}
          onChange={(e) => setSeriesId(e.target.value)}
          options={[
            { value: "", label: "Company property" },
            ...mySeries.map((s) => ({
              value: s.seriesId,
              label: `${s.label}: ${s.left} of ${s.instalmentCount} left, ${formatNaira(toKobo(s.amountKobo))}`,
            })),
          ]}
          error={errors?.seriesId}
        />
        <SelectField
          label="Signed agreement"
          name="agreementId"
          required
          placeholder={live.length === 0 ? "No signed agreement recorded" : "Choose the agreement"}
          defaultValue={valueOf(state, "agreementId", live.length === 1 ? live[0]!.id : "")}
          options={live.map((a) => ({ value: a.id, label: a.line }))}
          error={errors?.agreementId}
        />
        {chosen === null ? (
          <>
            <Field
              label="Property"
              name="label"
              maxLength={70}
              placeholder="Laptop not returned"
              defaultValue={valueOf(state, "label")}
              error={errors?.label}
            />
            <Field
              label="Amount (₦)"
              name="amount"
              inputMode="decimal"
              defaultValue={valueOf(state, "amount")}
              error={errors?.amount}
              hint="The value the agreement sets."
            />
          </>
        ) : null}
      </div>
      {chosen ? <input type="hidden" name="shownAmountKobo" value={chosen.amountKobo} /> : null}
      {chosen ? (
        <p className="m-0 text-sm" data-testid="set-off-series-amount">
          Comes off: {chosen.left} × {formatNaira(toKobo(chosen.instalmentKobo))} ={" "}
          {formatNaira(toKobo(chosen.amountKobo))}.
        </p>
      ) : null}
      <Field
        label="Reason"
        name="reason"
        required
        maxLength={500}
        placeholder="Leaving; the agreement allows the balance off final pay"
        defaultValue={valueOf(state, "reason")}
        error={errors?.reason}
      />
    </>
  );
}

/** "Set off against final pay": a loan's or advance's remainder, or company property. */
export function FinalSetOffForm({
  runId,
  workers,
  agreements,
  series,
}: {
  runId: string;
  workers: readonly SetOffWorker[];
  agreements: readonly SetOffAgreementItem[];
  series: readonly SetOffSeriesItem[];
}) {
  return (
    <TwoStepForm
      action={addFinalSetOffAction}
      hidden={{ runId }}
      label="Set off against final pay"
      previewLabel="Preview"
      confirmLabel="Add and recalculate"
      pendingLabel="Working it out…"
    >
      {(state) => (
        <SetOffFields state={state} workers={workers} agreements={agreements} series={series} />
      )}
    </TwoStepForm>
  );
}
