"use client";

import { useSay } from "@/components/words";
import Link from "next/link";
import { useActionState, useState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { PayRuleEffect } from "@/components/pay-rule-effect";
import { DEDUCTION_BASIS_OPTIONS } from "@/lib/payroll/deduction-basis";
import { OWN_PAY_LABEL } from "@/lib/payroll/own-pay";
import type { CapabilityPreview } from "@/server/capabilities/types";
import {
  acknowledgeAnomaliesAction,
  addAdjustmentAction,
  answerLeaveDaysAction,
  approveRunAction,
  carryInstalmentAction,
  createOffCycleRunAction,
  createRunAction,
  discardOffCycleRunAction,
  discardRegularRunAction,
  recalculateRunAction,
  removeAdjustmentAction,
  returnRunAction,
  setRotaPayExceptionAction,
  submitRunAction,
  type RunFormState,
} from "@/server/payroll/run-actions";
import { startingPeriod } from "@/lib/payroll/period-choice";
import { keepForm, useFormKey } from "@/lib/keep-form";

type Action = (prev: RunFormState, formData: FormData) => Promise<RunFormState>;

const GRID = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] items-start gap-4";

/** What the change will do, shown before the confirm press. */
function PreviewCard({ preview }: { preview: CapabilityPreview }) {
  return (
    <div
      data-testid="run-preview"
      className="flex flex-col gap-3 rounded-xl border border-foreground bg-surface p-4"
    >
      <p className="m-0 text-sm font-semibold">{preview.summary}</p>
      {preview.changes.length > 0 ? (
        <dl className="m-0 grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-1.5 text-sm">
          {preview.changes.map((c) => (
            <div key={c.label} className="contents">
              <dt className="text-fg-muted">{c.label}</dt>
              <dd className="m-0 text-right tabular-nums">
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

/**
 * A money write in two presses: the first shows the preview (worked out on the server without
 * writing), the second confirms. Editing a field after the preview asks for a fresh one.
 */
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
  /** `edited` is for a change no field reports itself (a button that ticks boxes). */
  children?: (state: RunFormState, edited: () => void) => React.ReactNode;
  buttonClass?: string;
}) {
  const [state, formAction] = useActionState<RunFormState, FormData>(action, null);
  const [editedAfter, setEditedAfter] = useState<RunFormState>(null);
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
      {/* React resets a form after its action, to the defaults the inputs mounted with; remount
          the fields with what was sent, so the confirm press sends what the preview showed. */}
      <div key={formKey} className="contents">
        {children?.(state, () => setEditedAfter(state))}
      </div>
      {confirming && preview ? <PreviewCard preview={preview} /> : null}
      {confirming && state?.ok && state.moneyEffect ? (
        <PayRuleEffect view={state.moneyEffect} />
      ) : null}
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

export const valueOf = (state: RunFormState, name: string, fallback = "") =>
  state?.values?.[name] ?? fallback;

export function CreateRunForm({
  periods,
  today,
  late,
}: {
  /** Newest first, without a regular run yet. */
  periods: { value: string; label: string; payDate: string }[];
  today: string;
  /** What to say about cycles whose pay day has passed with no run (`latePeriodsText`). */
  late: string | null;
}) {
  const start = startingPeriod(periods, today);
  return (
    <TwoStepForm
      action={createRunAction}
      hidden={{}}
      label="Prepare a payroll run"
      previewLabel="Preview the run"
      confirmLabel="Prepare the run"
      pendingLabel="Working it out…"
    >
      {(state) => (
        <div className={GRID}>
          {late ? (
            <p data-testid="late-periods" className="col-span-full m-0 text-sm font-medium">
              {late}
            </p>
          ) : null}
          <SelectField
            label="Pay period"
            hint="Already paid this cycle outside Metalira? Choose the next one."
            name="periodStart"
            required
            defaultValue={valueOf(state, "periodStart", start?.value ?? "")}
            options={periods.map((p) => ({ value: p.value, label: p.label }))}
            error={state && !state.ok ? state.fieldErrors?.periodStart : undefined}
          />
          <Field
            label="Pay date (optional)"
            name="payDate"
            type="date"
            defaultValue={valueOf(state, "payDate")}
            hint="Leave empty for the company's pay day."
            error={state && !state.ok ? state.fieldErrors?.payDate : undefined}
          />
        </div>
      )}
    </TwoStepForm>
  );
}

export function RecalculateForm({ runId }: { runId: string }) {
  return (
    <TwoStepForm
      action={recalculateRunAction}
      hidden={{ runId }}
      label="Recalculate the run"
      previewLabel="Recalculate"
      confirmLabel="Save the new figures"
      pendingLabel="Working it out…"
    />
  );
}

export function AddAdjustmentForm({
  runId,
  workers,
  oneOffOnly = false,
}: {
  runId: string;
  workers: { id: string; name: string; staffId: string }[];
  /** An off-cycle run (slice 5.7b) takes one-off items only. */
  oneOffOnly?: boolean;
}) {
  const say = useSay();
  return (
    <TwoStepForm
      action={addAdjustmentAction}
      hidden={{ runId }}
      label="Add an earning or deduction"
      previewLabel="Preview"
      confirmLabel="Add and recalculate"
      pendingLabel="Working it out…"
    >
      {(state) => {
        const errors = state && !state.ok ? state.fieldErrors : undefined;
        return (
          <>
            <div className={GRID}>
              <SelectField
                label={say("{Worker}")}
                name="workerId"
                required
                placeholder={say("Choose {a worker}")}
                defaultValue={valueOf(state, "workerId")}
                options={workers.map((w) => ({
                  value: w.id,
                  label: w.staffId ? `${w.name} · ${w.staffId}` : w.name,
                }))}
                error={errors?.workerId}
              />
              <SelectField
                label="Kind"
                name="kind"
                required
                defaultValue={valueOf(state, "kind", "earning")}
                options={[
                  { value: "earning", label: "Earning (taxed)" },
                  { value: "deduction", label: "Deduction (after tax)" },
                ]}
                error={errors?.kind}
              />
              <Field
                label="Item"
                name="label"
                required
                maxLength={80}
                placeholder="Supervisor allowance"
                defaultValue={valueOf(state, "label")}
                error={errors?.label}
              />
              <Field
                label="Amount (₦)"
                name="amount"
                inputMode="decimal"
                required
                placeholder="15,000"
                defaultValue={valueOf(state, "amount")}
                error={errors?.amount}
              />
              {oneOffOnly ? (
                <input type="hidden" name="instalments" value="1" />
              ) : (
                <Field
                  label="Instalments"
                  name="instalments"
                  type="number"
                  min={1}
                  max={60}
                  defaultValue={valueOf(state, "instalments", "1")}
                  hint="1 for a one-off; 3 for a repayment over 3 runs."
                  error={errors?.instalments}
                />
              )}
            </div>
            <SelectField
              label="Deductions: what it repays"
              name="deductionBasis"
              placeholder="Choose for a deduction"
              defaultValue={valueOf(state, "deductionBasis")}
              options={DEDUCTION_BASIS_OPTIONS}
              hint="Loss, damage or a fine never comes off wages this way."
              error={errors?.deductionBasis}
            />
            <Field
              label="Reason"
              name="reason"
              required
              maxLength={500}
              placeholder="Acting supervisor at Lekki, October"
              defaultValue={valueOf(state, "reason")}
              error={errors?.reason}
            />
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                name="pensionable"
                defaultChecked={valueOf(state, "pensionable") === "on"}
                className="size-4 accent-foreground"
              />
              Counts toward pension (earnings only)
            </label>
            {oneOffOnly ? null : (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  name="regular"
                  defaultChecked={valueOf(state, "regular") === "on"}
                  className="size-4 accent-foreground"
                />
                A recurring allowance, part of regular monthly pay (earnings over 2 or more
                instalments only; a bonus or arrears paid in instalments isn&apos;t)
              </label>
            )}
          </>
        );
      }}
    </TwoStepForm>
  );
}

export function CarryInstalmentForm({
  runId,
  seriesId,
  label,
}: {
  runId: string;
  seriesId: string;
  label: string;
}) {
  return (
    <TwoStepForm
      action={carryInstalmentAction}
      hidden={{ runId, seriesId }}
      label={label}
      previewLabel="Carry next instalment"
      confirmLabel="Carry and recalculate"
      pendingLabel="Working it out…"
    />
  );
}

export function RemoveAdjustmentForm({
  adjustmentId,
  label,
}: {
  adjustmentId: string;
  label: string;
}) {
  return (
    <TwoStepForm
      action={removeAdjustmentAction}
      hidden={{ adjustmentId }}
      label={`Remove ${label}`}
      previewLabel="Remove"
      confirmLabel="Remove and recalculate"
      pendingLabel="Working it out…"
    >
      {(state) => (
        <Field
          label="Reason for removing"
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

export interface AnomalyItem {
  id: string;
  title: string;
  body: string;
  workerName?: string | null;
  severity: "blocking" | "warning";
  acknowledged: boolean;
  /** Where it is put right: the person's page at the right section (slice 13.1). */
  fixes?: { label: string; href: string }[];
}

/**
 * Acknowledging warnings (slice PR.1, owner, 13 Dec 2026): tick boxes on the warnings shown and
 * not yet acknowledged, "Select all shown", one optional note, then "Mark selected as checked".
 * Blocking anomalies have no box: they are fixed and recalculated, never acknowledged.
 */
export function AcknowledgeForm({
  runId,
  anomalies,
  canAcknowledge,
}: {
  runId: string;
  anomalies: AnomalyItem[];
  canAcknowledge: boolean;
}) {
  const say = useSay();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [state, formAction] = useActionState<RunFormState, FormData>(async (prev, formData) => {
    const result = await acknowledgeAnomaliesAction(prev, formData);
    if (result?.ok) setSelected(new Set());
    return result;
  }, null);
  const selectable = anomalies.filter((a) => a.severity === "warning" && !a.acknowledged);
  const chosen = selectable.filter((a) => selected.has(a.id)).length;
  const allChosen = selectable.length > 0 && chosen === selectable.length;
  const toggle = (id: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Mark as checked"
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="runId" value={runId} />
      {canAcknowledge && selectable.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              setSelected(allChosen ? new Set() : new Set(selectable.map((a) => a.id)))
            }
            className="inline-flex h-11 items-center rounded-lg border border-line px-4 text-sm font-medium hover:bg-surface"
          >
            {allChosen ? "Clear selection" : `Select all shown (${selectable.length})`}
          </button>
          <span className="text-sm text-fg-muted" data-testid="anomalies-selected">
            {chosen} of {selectable.length} selected
          </span>
        </div>
      ) : null}
      {anomalies.length === 0 ? (
        <p className="m-0 text-sm">No problems match these filters.</p>
      ) : null}
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {anomalies.map((a) => (
          <li key={a.id}>
            <label
              data-testid="anomaly"
              className="flex cursor-pointer items-start gap-3 rounded-xl border border-line px-4 py-3.5"
            >
              {a.severity === "blocking" ? (
                <span
                  aria-hidden="true"
                  className="mt-1 inline-block size-[18px] shrink-0 rounded-full border-2 border-signal bg-signal"
                />
              ) : (
                <input
                  data-kept
                  type="checkbox"
                  name="anomalyId"
                  value={a.id}
                  checked={a.acknowledged || selected.has(a.id)}
                  onChange={(e) => toggle(a.id, e.target.checked)}
                  disabled={a.acknowledged || !canAcknowledge}
                  className="mt-0.5 size-[18px] shrink-0 accent-foreground"
                />
              )}
              <span className="flex min-w-0 flex-col gap-1">
                <span className="text-[15px] font-semibold">
                  {a.title}
                  {a.severity === "blocking" ? " · must fix" : ""}
                  {a.acknowledged ? " · checked" : ""}
                </span>
                <span className="text-sm text-fg-muted">{a.body}</span>
              </span>
            </label>
            {/* Outside the label, so opening a person never ticks the box. */}
            {a.fixes && a.fixes.length > 0 ? (
              <p className="m-0 flex flex-wrap gap-x-4 px-4 text-sm" data-testid="anomaly-fix">
                {a.fixes.map((fix) => (
                  <Link
                    key={fix.href}
                    href={fix.href}
                    className="inline-flex min-h-11 items-center"
                  >
                    {fix.label}
                    {a.workerName ? <span className="sr-only"> · {a.workerName}</span> : null}
                  </Link>
                ))}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      {state?.ok && state.message ? (
        <p role="status" className="m-0 text-sm font-medium">
          {state.message}
        </p>
      ) : null}
      {canAcknowledge && selectable.length > 0 ? (
        <>
          <Field
            label="Note (optional)"
            name="note"
            maxLength={500}
            hint="One note for everything you mark now. It is kept with your name and the time."
            placeholder={say("Checked with the {site} supervisors; open days are paid next run")}
            error={state && !state.ok ? state.fieldErrors?.note : undefined}
          />
          <SubmitButton
            pendingLabel="Saving…"
            disabled={chosen === 0}
            className="sm:w-auto sm:self-start sm:px-5"
          >
            {`Mark selected as checked (${chosen})`}
          </SubmitButton>
        </>
      ) : null}
    </form>
  );
}

export function SubmitRunForm({ runId }: { runId: string }) {
  return (
    <TwoStepForm
      action={submitRunAction}
      hidden={{ runId }}
      label="Submit to Finance"
      previewLabel="Submit to Finance"
      confirmLabel="Confirm and submit"
      pendingLabel="Submitting…"
    />
  );
}

export function ReturnRunForm({ runId }: { runId: string }) {
  return (
    <TwoStepForm
      action={returnRunAction}
      hidden={{ runId }}
      label="Return to HR"
      previewLabel="Return to HR"
      confirmLabel="Confirm and return"
      pendingLabel="Returning…"
    >
      {(state) => (
        <Field
          label="Reason"
          name="reason"
          required
          maxLength={500}
          placeholder="Night overtime at Apapa isn't approved yet"
          defaultValue={valueOf(state, "reason")}
          error={state && !state.ok ? state.fieldErrors?.reason : undefined}
        />
      )}
    </TwoStepForm>
  );
}

/**
 * Slice MC.1 (owner decision, 5 Dec 2026): when the run holds the person's own pay, the approval
 * or release needs this box ticked; the database records it with the decision.
 */
export function OwnPayTick({ state }: { state: RunFormState | null }) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input
        type="checkbox"
        name="ownPayAcknowledged"
        required
        defaultChecked={valueOf(state, "ownPayAcknowledged") === "on"}
        className="mt-0.5 size-4 shrink-0 accent-foreground"
      />
      <span>
        {OWN_PAY_LABEL}. I am approving or releasing pay that includes my own.
        {state && !state.ok && state.fieldErrors?.ownPayAcknowledged ? (
          <span className="mt-1 block text-xs font-medium">
            {state.fieldErrors.ownPayAcknowledged}
          </span>
        ) : null}
      </span>
    </label>
  );
}

export function ApproveRunForm({ runId, ownPay = false }: { runId: string; ownPay?: boolean }) {
  return (
    <TwoStepForm
      action={approveRunAction}
      hidden={{ runId }}
      label="Approve the run"
      previewLabel="Check and approve"
      confirmLabel="Confirm and approve"
      pendingLabel="Checking the inputs…"
    >
      {ownPay ? (state) => <OwnPayTick state={state} /> : undefined}
    </TwoStepForm>
  );
}

export interface OffCycleWorkerOption {
  id: string;
  name: string;
  staffId: string;
  /** "Last day 5 Oct 2026", "Started 1 Oct 2026", or null. */
  note: string | null;
}

/**
 * "New off-cycle run" (slice 5.7b): why, the pay period and pay date, the workers (ticked from a
 * list you can filter by name or staff ID) and HR's reason. Two presses: the preview works the run
 * out for the ticked workers; the second creates it.
 */
export function OffCycleRunForm({
  periods,
  reasons,
  workers,
  defaultPayDate,
}: {
  periods: { value: string; label: string }[];
  reasons: { value: string; label: string; hint: string }[];
  workers: OffCycleWorkerOption[];
  defaultPayDate: string;
}) {
  const say = useSay();
  const [filter, setFilter] = useState("");
  const [reason, setReason] = useState(reasons[0]?.value ?? "");
  const needle = filter.trim().toLowerCase();
  return (
    <TwoStepForm
      action={createOffCycleRunAction}
      hidden={{}}
      label="New off-cycle run"
      previewLabel="Preview the off-cycle run"
      confirmLabel="Prepare the off-cycle run"
      pendingLabel="Working it out…"
    >
      {(state) => {
        const errors = state && !state.ok ? state.fieldErrors : undefined;
        const ticked = new Set(valueOf(state, "workerIds").split(",").filter(Boolean));
        const chosenReason = reason;
        return (
          <>
            <div className={GRID}>
              <SelectField
                label="Why off-cycle"
                name="reason"
                required
                value={chosenReason}
                onChange={(e) => setReason(e.currentTarget.value)}
                options={reasons.map((r) => ({ value: r.value, label: r.label }))}
                hint={reasons.find((r) => r.value === reason)?.hint}
                error={errors?.reason}
              />
              <SelectField
                label="Pay period"
                name="periodStart"
                required
                defaultValue={valueOf(state, "periodStart", periods[0]?.value ?? "")}
                options={periods}
                hint={say("For a final pay, the period holding the {worker}'s last day.")}
                error={errors?.periodStart}
              />
              <Field
                label="Pay date"
                name="payDate"
                type="date"
                required
                defaultValue={valueOf(state, "payDate", defaultPayDate)}
                hint="In the period or up to 45 days after it; any later date for a correction or one-off."
                error={errors?.payDate}
              />
            </div>
            <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
              <legend className="mb-1.5 text-[13px] font-medium">{say("{Workers}")}</legend>
              <input
                data-kept
                type="search"
                aria-label={say("Filter {workers} by name or staff ID")}
                placeholder="Filter by name or staff ID"
                value={filter}
                onChange={(e) => setFilter(e.currentTarget.value)}
                className="h-11 w-full rounded-lg border border-line bg-background px-3 text-[15px]"
              />
              <ul
                data-testid="off-cycle-workers"
                className="m-0 flex max-h-72 list-none flex-col overflow-y-auto rounded-lg border border-line p-0"
              >
                {workers.map((w) => {
                  const shown =
                    needle === "" ||
                    w.name.toLowerCase().includes(needle) ||
                    w.staffId.toLowerCase().includes(needle);
                  return (
                    <li
                      key={w.id}
                      className={shown ? "border-b border-line last:border-b-0" : "hidden"}
                    >
                      <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 text-sm">
                        <input
                          type="checkbox"
                          name="workerIds"
                          value={w.id}
                          defaultChecked={ticked.has(w.id)}
                          className="size-[18px] shrink-0 accent-foreground"
                        />
                        <span className="flex min-w-0 flex-col">
                          <span className="font-medium">
                            {w.name}
                            {w.staffId ? (
                              <span className="text-fg-muted"> · {w.staffId}</span>
                            ) : null}
                          </span>
                          {w.note ? <span className="text-xs text-fg-muted">{w.note}</span> : null}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              {errors?.workerIds ? (
                <p className="m-0 text-xs font-medium">{errors.workerIds}</p>
              ) : null}
            </fieldset>
            <Field
              label="Reason"
              name="note"
              required
              maxLength={500}
              placeholder="Resigned, last day 5 October"
              defaultValue={valueOf(state, "note")}
              error={errors?.note}
            />
          </>
        );
      }}
    </TwoStepForm>
  );
}

export function DiscardOffCycleForm({ runId }: { runId: string }) {
  return (
    <TwoStepForm
      action={discardOffCycleRunAction}
      hidden={{ runId }}
      label="Discard this off-cycle run"
      previewLabel="Discard"
      confirmLabel="Confirm and discard"
      pendingLabel="Discarding…"
    >
      {(state) => (
        <Field
          label="Reason"
          name="reason"
          required
          maxLength={500}
          placeholder="Paid in the regular run instead"
          defaultValue={valueOf(state, "reason")}
          error={state && !state.ok ? state.fieldErrors?.reason : undefined}
        />
      )}
    </TwoStepForm>
  );
}

/** Slice PR.1 (owner, 13 Dec 2026): discard a regular draft that was never submitted. */
export function DiscardRegularForm({ runId }: { runId: string }) {
  return (
    <TwoStepForm
      action={discardRegularRunAction}
      hidden={{ runId }}
      label="Discard this draft"
      previewLabel="Discard this draft"
      confirmLabel="Confirm and discard"
      pendingLabel="Discarding…"
    >
      {(state) => (
        <Field
          label="Reason"
          name="reason"
          required
          maxLength={500}
          placeholder="Prepared before the October timesheets were approved"
          defaultValue={valueOf(state, "reason")}
          error={state && !state.ok ? state.fieldErrors?.reason : undefined}
        />
      )}
    </TwoStepForm>
  );
}

/** "Use usual days" for one person for this pay cycle, or back to the rota (slice 12.7). */
export function RotaPayExceptionForm({
  periodStart,
  people,
  undo,
}: {
  periodStart: string;
  people?: readonly { id: string; name: string }[];
  undo?: { id: string; name: string };
}) {
  const label = undo ? `Put ${undo.name} back on the rota` : "Use usual days for one person";
  return (
    <TwoStepForm
      action={setRotaPayExceptionAction}
      hidden={{
        periodStart,
        usualDays: undo ? "no" : "yes",
        ...(undo ? { workerId: undo.id } : {}),
      }}
      label={label}
      previewLabel={undo ? "Back to the rota" : "Use usual days"}
      confirmLabel="Confirm"
      pendingLabel="Saving…"
    >
      {(state) => (
        <div className={GRID}>
          {people ? (
            <SelectField
              label="Person"
              name="workerId"
              required
              placeholder="Choose the person"
              defaultValue={valueOf(state, "workerId")}
              options={people.map((x) => ({ value: x.id, label: x.name }))}
              error={state && !state.ok ? state.fieldErrors?.workerId : undefined}
            />
          ) : null}
          <Field
            label="Reason"
            name="reason"
            required
            maxLength={300}
            placeholder={undo ? "Their rota was right" : "Her October shifts were never planned"}
            defaultValue={valueOf(state, "reason")}
            error={state && !state.ok ? state.fieldErrors?.reason : undefined}
          />
        </div>
      )}
    </TwoStepForm>
  );
}

/**
 * Leave days with no shift (slice 12.10): tick which were working days for one person's leave, with
 * a reason. The first press shows the pay before and after.
 */
export function LeaveDaysForm({
  runId,
  requestId,
  name,
  days,
}: {
  runId: string;
  requestId: string;
  name: string;
  /** The days that can be answered, oldest first, with their dates in words. */
  days: { value: string; label: string; working: boolean }[];
}) {
  return (
    <TwoStepForm
      action={answerLeaveDaysAction}
      hidden={{ runId, requestId, days: days.map((d) => d.value).join(",") }}
      label={`Leave days with no shift for ${name}`}
      previewLabel="Check the pay"
      confirmLabel="Confirm and recalculate"
      pendingLabel="Working…"
    >
      {(state, edited) => (
        <>
          <WorkingDays
            days={days}
            onAll={edited}
            ticked={
              state?.values?.working === undefined
                ? days.filter((d) => d.working).map((d) => d.value)
                : state.values.working.split(",")
            }
          />
          <LeaveDaysReason state={state} />
        </>
      )}
    </TwoStepForm>
  );
}

/** Takes the answer for these days back. */
export function LeaveDaysUndoForm({
  runId,
  requestId,
  name,
  days,
}: {
  runId: string;
  requestId: string;
  name: string;
  days: string[];
}) {
  return (
    <TwoStepForm
      action={answerLeaveDaysAction}
      hidden={{ runId, requestId, days: days.join(","), takeBack: "true" }}
      label={`Take back the answer for ${name}`}
      previewLabel="Check the pay"
      confirmLabel="Confirm and take back"
      pendingLabel="Working…"
    >
      {(state) => <LeaveDaysReason state={state} />}
    </TwoStepForm>
  );
}

function LeaveDaysReason({ state }: { state: RunFormState }) {
  return (
    <Field
      label="Reason"
      name="reason"
      required
      maxLength={300}
      hint="How you know, for example from the supervisor. Whoever approves the run sees it."
      defaultValue={valueOf(state, "reason")}
      error={state && !state.ok ? state.fieldErrors?.reason : undefined}
    />
  );
}

function WorkingDays({
  days,
  ticked,
  onAll,
}: {
  days: { value: string; label: string }[];
  ticked: string[];
  onAll: () => void;
}) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(ticked));
  const all = (on: boolean) => () => {
    setChosen(new Set(on ? days.map((d) => d.value) : []));
    onAll();
  };
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
      <legend className="mb-1 text-[13px] font-medium">
        Tick each day they would have worked. The rest are days off.
      </legend>
      <input
        type="hidden"
        name="working"
        value={days
          .filter((d) => chosen.has(d.value))
          .map((d) => d.value)
          .join(",")}
      />
      <div className="flex gap-4 text-sm">
        <button type="button" onClick={all(true)} className="min-h-11 text-signal">
          All
        </button>
        <button type="button" onClick={all(false)} className="min-h-11 text-signal">
          None
        </button>
      </div>
      <div className="flex max-h-72 flex-col gap-1.5 overflow-y-auto">
        {days.map((d) => (
          <label key={d.value} className="flex min-h-9 items-center gap-2.5 text-sm">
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
