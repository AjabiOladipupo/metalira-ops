"use client";

import { useActionState, useId, useState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  KPI_DIRECTIONS,
  KPI_DIRECTION_LABELS,
  RISK_KINDS,
  RISK_KIND_LABELS,
  RISK_LEVELS,
  RISK_LEVEL_LABELS,
  RISK_STATUSES,
  RISK_STATUS_LABELS,
  type KpiDirection,
  type RiskKind,
  type RiskLevel,
  type RiskStatus,
} from "@/lib/project-kpis";
import { cn } from "@/lib/utils";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import {
  logRiskAction,
  recordReadingAction,
  retireKpiAction,
  saveKpiAction,
  updateRiskAction,
} from "@/server/projects/kpi-actions";
import { keepForm } from "@/lib/keep-form";

/**
 * A project's KPI and risk log forms (slice 8.3, docs/PHASE_8.md "What 8.3 built"). Each posts to
 * a Server Action that goes through `mutate()`; the database checks everything again (role, area,
 * a cancelled project, the amber side, the owner, the reading date) and works out each reading's
 * status itself.
 */

const GRID = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] items-start gap-4";

export interface Option {
  value: string;
  label: string;
}

function Saved({ state, testId }: { state: CompanyFormState; testId?: string }) {
  if (!state?.ok) return null;
  return (
    <p role="status" className="m-0 text-sm font-medium" data-testid={testId}>
      {state.message}
    </p>
  );
}

function Refused({ state }: { state: CompanyFormState }) {
  return state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null;
}

function TextArea({
  label,
  name,
  defaultValue,
  error,
  hint,
  maxLength,
}: {
  label: string;
  name: string;
  defaultValue: string;
  error?: string;
  hint?: string;
  maxLength: number;
}) {
  const id = useId();
  const note = error ?? hint;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">
        {label}
      </label>
      <textarea
        id={id}
        name={name}
        rows={3}
        maxLength={maxLength}
        defaultValue={defaultValue}
        aria-invalid={error ? true : undefined}
        aria-describedby={note ? `${id}-note` : undefined}
        className="w-full min-w-0 rounded-lg border border-line bg-background px-3 py-2.5 text-[15px] text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal aria-invalid:border-foreground"
      />
      {note ? (
        <p
          id={`${id}-note`}
          className={cn("m-0 text-xs", error ? "font-medium text-foreground" : "text-fg-muted")}
        >
          {note}
        </p>
      ) : null}
    </div>
  );
}

const LEVEL_OPTIONS = RISK_LEVELS.map((l) => ({ value: l, label: RISK_LEVEL_LABELS[l] }));

// ---------------------------------------------------------------------------
// KPIs
// ---------------------------------------------------------------------------

export interface KpiFormValues {
  id: string;
  name: string;
  unit: string;
  direction: KpiDirection;
  target: string;
  amber: string;
  updatedAt: string;
}

/** "Add a KPI", or change one's name, target and threshold (unit and direction stay). */
export function KpiForm({ projectId, kpi }: { projectId: string; kpi?: KpiFormValues }) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(saveKpiAction, null);
  const values = state && !state.ok ? state.values : undefined;
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const pick = (name: "name" | "unit" | "target" | "amber") => values?.[name] ?? kpi?.[name] ?? "";
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label={kpi ? `Change ${kpi.name}` : "Add a target"}
      data-testid={kpi ? "kpi-edit-form" : "kpi-add-form"}
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="projectId" value={projectId} />
      {kpi ? (
        <>
          <input type="hidden" name="kpiId" value={kpi.id} />
          <input type="hidden" name="direction" value={kpi.direction} />
          <input type="hidden" name="expectedUpdatedAt" value={kpi.updatedAt} />
        </>
      ) : null}
      <div className={GRID}>
        <Field
          label="Target name"
          name="name"
          required
          maxLength={120}
          defaultValue={pick("name")}
          placeholder="First-pass inspection"
          error={errors?.name}
        />
        {kpi ? null : (
          <>
            <Field
              label="Unit"
              name="unit"
              required
              maxLength={20}
              defaultValue={pick("unit")}
              placeholder="%"
              hint="Such as %, days or doors. Fixed once added."
              error={errors?.unit}
            />
            <SelectField
              label="Better when"
              name="direction"
              defaultValue={values?.direction ?? "higher"}
              options={KPI_DIRECTIONS.map((d) => ({ value: d, label: KPI_DIRECTION_LABELS[d] }))}
              hint="Fixed once added."
              error={errors?.direction}
            />
          </>
        )}
        <Field
          label="Number to reach"
          name="target"
          required
          inputMode="decimal"
          maxLength={20}
          defaultValue={pick("target")}
          placeholder="95"
          error={errors?.target}
        />
        <Field
          label="Warn at (optional)"
          name="amber"
          inputMode="decimal"
          maxLength={20}
          defaultValue={pick("amber")}
          hint="Between green and red: below the target when higher is better, above it when lower is."
          error={errors?.amber}
        />
      </div>
      <Refused state={state} />
      <SubmitButton pendingLabel="Saving…" className="sm:w-auto sm:self-start sm:px-5">
        {kpi ? "Save target" : "Add target"}
      </SubmitButton>
      <Saved state={state} testId={kpi ? "kpi-saved" : "kpi-added"} />
    </form>
  );
}

/** "Retire" on a KPI in use. */
export function RetireKpiButton({
  projectId,
  kpiId,
  name,
}: {
  projectId: string;
  kpiId: string;
  name: string;
}) {
  const [state, formAction, pending] = useActionState<CompanyFormState, FormData>(
    retireKpiAction,
    null,
  );
  return (
    <form action={formAction} onReset={keepForm(state)} className="flex flex-col items-start gap-1">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="kpiId" value={kpiId} />
      <Button
        type="submit"
        variant="outline"
        size="sm"
        disabled={pending}
        aria-label={`Retire ${name}`}
      >
        {pending ? "Retiring…" : "Retire target"}
      </Button>
      {state && !state.ok && state.formError ? (
        <span className="text-xs font-medium">{state.formError}</span>
      ) : null}
    </form>
  );
}

/** "Record reading", or with `correctsId` a correction of an earlier reading (reason needed). */
export function ReadingForm({
  projectId,
  kpiId,
  kpiName,
  unit,
  today,
  correctsId,
  correctsOn,
}: {
  projectId: string;
  kpiId: string;
  kpiName: string;
  unit: string;
  today: string;
  correctsId?: string;
  /** The corrected reading's date: a correction keeps it (review M1). */
  correctsOn?: string;
}) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(recordReadingAction, null);
  const values = state && !state.ok ? state.values : undefined;
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label={correctsId ? `Correct a reading of ${kpiName}` : `Record a reading of ${kpiName}`}
      data-testid={correctsId ? "kpi-correct-form" : "kpi-reading-form"}
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="kpiId" value={kpiId} />
      {correctsId ? <input type="hidden" name="correctsId" value={correctsId} /> : null}
      <div className={GRID}>
        <Field
          label={`Reading (${unit})`}
          name="value"
          required
          inputMode="decimal"
          maxLength={20}
          defaultValue={values?.value ?? ""}
          error={errors?.value}
        />
        {correctsId && correctsOn ? (
          <>
            <input type="hidden" name="measuredOn" value={correctsOn} />
            <Field
              label="Measured on"
              type="date"
              readOnly
              value={correctsOn}
              hint="A correction keeps the date and target of the reading it corrects."
              error={errors?.measuredOn}
            />
          </>
        ) : (
          <Field
            label="Measured on"
            name="measuredOn"
            type="date"
            required
            max={today}
            defaultValue={values?.measuredOn ?? today}
            error={errors?.measuredOn}
          />
        )}
        <Field
          label={correctsId ? "Why it is corrected" : "Note (optional)"}
          name="note"
          required={Boolean(correctsId)}
          maxLength={500}
          defaultValue={values?.note ?? ""}
          error={errors?.note}
        />
      </div>
      <Refused state={state} />
      <SubmitButton pendingLabel="Recording…" className="sm:w-auto sm:self-start sm:px-5">
        {correctsId ? "Record correction" : "Record reading"}
      </SubmitButton>
      <Saved state={state} testId={correctsId ? "kpi-corrected" : "kpi-recorded"} />
    </form>
  );
}

// ---------------------------------------------------------------------------
// Risks and issues
// ---------------------------------------------------------------------------

function RatingFields({
  kind,
  values,
  errors,
  initial,
}: {
  kind: RiskKind;
  values?: Partial<Record<string, string>>;
  errors?: Partial<Record<string, string>>;
  initial?: { likelihood: RiskLevel | null; impact: RiskLevel | null; severity: RiskLevel | null };
}) {
  return kind === "risk" ? (
    <>
      <SelectField
        label="Likelihood"
        name="likelihood"
        defaultValue={values?.likelihood ?? initial?.likelihood ?? "medium"}
        options={LEVEL_OPTIONS}
        error={errors?.likelihood}
      />
      <SelectField
        label="Impact"
        name="impact"
        defaultValue={values?.impact ?? initial?.impact ?? "medium"}
        options={LEVEL_OPTIONS}
        error={errors?.impact}
      />
    </>
  ) : (
    <SelectField
      label="Severity"
      name="severity"
      defaultValue={values?.severity ?? initial?.severity ?? "medium"}
      options={LEVEL_OPTIONS}
      error={errors?.severity}
    />
  );
}

/** "Log a risk or issue". */
export function RiskForm({ projectId, owners }: { projectId: string; owners: Option[] }) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(logRiskAction, null);
  const values = state && !state.ok ? state.values : undefined;
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const [kind, setKind] = useState<RiskKind>(values?.kind === "issue" ? "issue" : "risk");
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Add a risk or problem"
      data-testid="risk-log-form"
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="projectId" value={projectId} />
      <div className={GRID}>
        <SelectField
          label="Kind"
          name="kind"
          value={kind}
          onChange={(e) => setKind(e.target.value === "issue" ? "issue" : "risk")}
          options={RISK_KINDS.map((k) => ({ value: k, label: RISK_KIND_LABELS[k] }))}
          hint="A risk may happen; an issue has happened."
          error={errors?.kind}
        />
        <Field
          label="What it is"
          name="title"
          required
          maxLength={160}
          defaultValue={values?.title ?? ""}
          placeholder="Lift access not confirmed"
          error={errors?.title}
        />
        <RatingFields kind={kind} values={values} errors={errors} />
        <SelectField
          label="Looked after by (optional)"
          name="ownerMembershipId"
          defaultValue={values?.ownerMembershipId ?? ""}
          placeholder="No owner yet"
          options={owners}
          hint="A manager on the project or its manager."
          error={errors?.ownerMembershipId}
        />
      </div>
      <TextArea
        label="More about it (optional)"
        name="description"
        maxLength={2000}
        defaultValue={values?.description ?? ""}
        error={errors?.description}
      />
      <TextArea
        label="What is being done (optional)"
        name="mitigation"
        maxLength={2000}
        hint="What is being done to prevent it or deal with it."
        defaultValue={values?.mitigation ?? ""}
        error={errors?.mitigation}
      />
      <Refused state={state} />
      <SubmitButton pendingLabel="Logging…" className="sm:w-auto sm:self-start sm:px-5">
        Log it
      </SubmitButton>
      <Saved state={state} testId="risk-logged" />
    </form>
  );
}

export interface RiskFormValues {
  id: string;
  kind: RiskKind;
  title: string;
  seq: number;
  status: RiskStatus;
  likelihood: RiskLevel | null;
  impact: RiskLevel | null;
  severity: RiskLevel | null;
  ownerMembershipId: string | null;
  mitigation: string | null;
}

/** "Save update": the new state of a risk or issue and why, as a new entry in its history. */
export function RiskUpdateForm({
  projectId,
  risk,
  owners,
}: {
  projectId: string;
  risk: RiskFormValues;
  owners: Option[];
}) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(updateRiskAction, null);
  const values = state && !state.ok ? state.values : undefined;
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  // An owner named before who has since left the project stays choosable on this risk.
  const ownerOptions =
    risk.ownerMembershipId && !owners.some((o) => o.value === risk.ownerMembershipId)
      ? [...owners, { value: risk.ownerMembershipId, label: "Current owner (off the project)" }]
      : owners;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label={`Update ${risk.title}`}
      data-testid="risk-update-form"
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="riskId" value={risk.id} />
      <input type="hidden" name="kind" value={risk.kind} />
      <input type="hidden" name="expectedSeq" value={risk.seq} />
      <div className={GRID}>
        <SelectField
          label="Status"
          name="status"
          defaultValue={values?.status ?? risk.status}
          options={RISK_STATUSES.map((s) => ({ value: s, label: RISK_STATUS_LABELS[s] }))}
          error={errors?.status}
        />
        <RatingFields kind={risk.kind} values={values} errors={errors} initial={risk} />
        <SelectField
          label="Owner"
          name="ownerMembershipId"
          defaultValue={values?.ownerMembershipId ?? risk.ownerMembershipId ?? ""}
          placeholder="No owner"
          options={ownerOptions}
          error={errors?.ownerMembershipId}
        />
      </div>
      <TextArea
        label="What is being done (optional)"
        name="mitigation"
        maxLength={2000}
        defaultValue={values?.mitigation ?? risk.mitigation ?? ""}
        error={errors?.mitigation}
      />
      <Field
        label="Why it changes"
        name="reason"
        required
        maxLength={500}
        defaultValue={values?.reason ?? ""}
        error={errors?.reason}
      />
      <Refused state={state} />
      <SubmitButton pendingLabel="Saving…" className="sm:w-auto sm:self-start sm:px-5">
        Save update
      </SubmitButton>
      <Saved state={state} testId="risk-updated" />
    </form>
  );
}
