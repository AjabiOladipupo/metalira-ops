"use client";

import { useActionState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import {
  decideBudgetLineAction,
  removeBudgetLineAction,
  saveBudgetLineAction,
} from "@/server/projects/budget-actions";
import { keepForm } from "@/lib/keep-form";

/**
 * A project's Budget forms (slice 8.4, docs/PHASE_8.md "What 8.4 built"): add a line, change a
 * line (its next version, with a reason) and remove one (with a reason). Each posts to a Server
 * Action that goes through `mutate()`; the database checks everything again (the version seen,
 * the category, the phase, the amount in kobo). Slice 8.8: a second person approves or rejects a
 * waiting version (never the person who entered it).
 */

const GRID = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] items-start gap-4";

export interface Option {
  value: string;
  label: string;
}

/** A line as the change form shows it. */
export interface BudgetLineFormValues {
  lineId: string;
  version: number;
  /** `labour`, `materials` or `cost:<id>`. */
  category: string;
  phaseId: string | null;
  description: string;
  /** Naira as typed, e.g. "1250000.50". */
  amount: string;
}

function Saved({ state, testId }: { state: CompanyFormState; testId?: string }) {
  if (!state?.ok) return null;
  return (
    <p role="status" className="m-0 text-sm font-medium" data-testid={testId}>
      {state.message}
    </p>
  );
}

/** "Add line", or with `line` "Save change" (the line's next version). */
export function BudgetLineForm({
  projectId,
  categories,
  phases,
  line,
}: {
  projectId: string;
  categories: Option[];
  phases: Option[];
  line?: BudgetLineFormValues;
}) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(
    saveBudgetLineAction,
    null,
  );
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const values = state && !state.ok ? state.values : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label={line ? "Change budget line" : "Add a budget line"}
      className="flex flex-col gap-3"
      data-testid={line ? "budget-change-form" : "budget-line-form"}
    >
      <input type="hidden" name="projectId" value={projectId} />
      {line ? (
        <>
          <input type="hidden" name="lineId" value={line.lineId} />
          <input type="hidden" name="baseVersion" value={line.version} />
        </>
      ) : null}
      <div className={GRID}>
        <SelectField
          label="Category"
          name="category"
          required
          defaultValue={values?.category ?? line?.category ?? ""}
          placeholder="Choose"
          options={categories}
          error={errors?.category}
        />
        <SelectField
          label="Stage"
          name="phaseId"
          defaultValue={values?.phaseId ?? line?.phaseId ?? ""}
          placeholder="Whole project"
          options={phases}
          error={errors?.phaseId}
        />
        <Field
          label="Amount (₦)"
          name="amount"
          inputMode="decimal"
          required
          autoComplete="off"
          placeholder="250000"
          defaultValue={values?.amount ?? line?.amount ?? ""}
          error={errors?.amount}
        />
      </div>
      <Field
        label="What it is for"
        name="description"
        required
        maxLength={200}
        defaultValue={values?.description ?? line?.description ?? ""}
        error={errors?.description}
      />
      {line ? (
        <Field
          label="Why it changes"
          name="reason"
          required
          maxLength={500}
          defaultValue={values?.reason ?? ""}
          error={errors?.reason}
          hint="Kept with the new version. The old amount stays in the history."
        />
      ) : null}
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      <SubmitButton pendingLabel="Saving…" className="sm:w-auto sm:self-start sm:px-5">
        {line ? "Save change" : "Add line"}
      </SubmitButton>
      <Saved state={state} testId={line ? "budget-line-changed" : "budget-line-added"} />
    </form>
  );
}

/** "Remove line": the line's last version, with a reason. */
export function RemoveBudgetLineForm({
  projectId,
  lineId,
  version,
}: {
  projectId: string;
  lineId: string;
  version: number;
}) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(
    removeBudgetLineAction,
    null,
  );
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Remove budget line"
      className="flex flex-col gap-3"
      data-testid="budget-remove-form"
    >
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="lineId" value={lineId} />
      <input type="hidden" name="baseVersion" value={version} />
      <Field
        label="Why it is removed"
        name="reason"
        required
        maxLength={500}
        error={errors?.reason}
      />
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      <SubmitButton pendingLabel="Removing…" className="sm:w-auto sm:self-start sm:px-5">
        Remove line
      </SubmitButton>
      <Saved state={state} testId="budget-line-removed" />
    </form>
  );
}

/** "Approve" or "Reject" a waiting version (slice 8.8). A rejection needs a reason. */
export function DecideBudgetLineForm({
  projectId,
  versionId,
}: {
  projectId: string;
  versionId: string;
}) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(
    decideBudgetLineAction,
    null,
  );
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const values = state && !state.ok ? state.values : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Approve or reject budget line"
      className="flex flex-col gap-3"
      data-testid="budget-decide-form"
    >
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="versionId" value={versionId} />
      <Field
        label="Reason"
        name="reason"
        maxLength={500}
        defaultValue={values?.reason ?? ""}
        error={errors?.reason}
        hint="Needed to reject; optional to approve."
      />
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="decision" value="approved" size="sm">
          Approve
        </Button>
        <Button type="submit" name="decision" value="rejected" variant="outline" size="sm">
          Reject
        </Button>
      </div>
      <Saved state={state} testId="budget-line-decided" />
    </form>
  );
}
