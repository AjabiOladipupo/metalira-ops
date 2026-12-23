"use client";

import { useActionState, useId } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  MAX_SCOPE_NOTE,
  MAX_SCOPE_PART,
  MAX_SCOPE_SUMMARY,
  SCOPE_PARTS,
  SCOPE_PART_HINTS,
  SCOPE_PART_LABELS,
  type ScopeStatement,
} from "@/lib/project-scope";
import { cn } from "@/lib/utils";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import {
  decideScopeChangeAction,
  raiseScopeChangeAction,
  setProjectScopeAction,
} from "@/server/projects/scope-actions";
import { keepForm } from "@/lib/keep-form";

/**
 * A project's Scope forms (slice 8.2, docs/PHASE_8.md "What 8.2 built"): the first statement, a
 * change request, and the decision on one. Each posts to a Server Action that goes through
 * `mutate()`; the database checks everything again (two different people, the version in force,
 * no amounts).
 */

function Saved({ state, testId }: { state: CompanyFormState; testId?: string }) {
  if (!state?.ok) return null;
  return (
    <p role="status" className="m-0 text-sm font-medium" data-testid={testId}>
      {state.message}
    </p>
  );
}

function TextArea({
  label,
  name,
  defaultValue,
  error,
  hint,
  rows = 4,
  maxLength,
  required = false,
}: {
  label: string;
  name: string;
  defaultValue: string;
  error?: string;
  hint?: string;
  rows?: number;
  maxLength: number;
  required?: boolean;
}) {
  const id = useId();
  const note = error ?? hint;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">
        {label}
        {required ? null : <span className="font-normal text-fg-muted"> (optional)</span>}
      </label>
      <textarea
        id={id}
        name={name}
        rows={rows}
        maxLength={maxLength}
        required={required}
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

function StatementFields({
  initial,
  values,
  errors,
}: {
  initial: ScopeStatement | null;
  values?: Partial<Record<string, string>>;
  errors?: Partial<Record<string, string>>;
}) {
  return (
    <>
      {SCOPE_PARTS.map((part) => (
        <TextArea
          key={part}
          label={SCOPE_PART_LABELS[part]}
          name={part}
          required={part === "deliverables"}
          maxLength={MAX_SCOPE_PART}
          hint={SCOPE_PART_HINTS[part]}
          defaultValue={values?.[part] ?? initial?.[part] ?? ""}
          error={errors?.[part]}
        />
      ))}
    </>
  );
}

/** "Save scope": the first statement, version 1. Later changes are requests. */
export function ScopeForm({ projectId }: { projectId: string }) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(
    setProjectScopeAction,
    null,
  );
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const values = state && !state.ok ? state.values : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Write down the work"
      className="flex flex-col gap-4"
      data-testid="scope-form"
    >
      <input type="hidden" name="projectId" value={projectId} />
      <p className="m-0 text-sm text-fg-muted">
        Saved as version 1. After that, the scope changes only through a change request that the
        project&apos;s manager or an owner approves. No amounts: costing goes on the budget.
      </p>
      <StatementFields initial={null} values={values} errors={errors} />
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      <SubmitButton pendingLabel="Saving…" className="sm:w-auto sm:self-start sm:px-5">
        Save scope
      </SubmitButton>
      <Saved state={state} testId="scope-saved" />
    </form>
  );
}

/** "Raise change request": the whole statement as it would read, with what, why and impact. */
export function ScopeChangeForm({
  projectId,
  baseVersionId,
  baseVersion,
  current,
}: {
  projectId: string;
  baseVersionId: string;
  baseVersion: number;
  current: ScopeStatement;
}) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(
    raiseScopeChangeAction,
    null,
  );
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const values = state && !state.ok ? state.values : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Ask for a change to the work"
      className="flex flex-col gap-4"
      data-testid="scope-change-form"
    >
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="baseVersionId" value={baseVersionId} />
      <p className="m-0 text-sm text-fg-muted">
        Against version {baseVersion}. Edit the parts that change; the rest stays as it is. Someone
        other than you decides it. No amounts.
      </p>
      <TextArea
        label="What changes"
        name="summary"
        required
        rows={2}
        maxLength={MAX_SCOPE_SUMMARY}
        defaultValue={values?.summary ?? ""}
        error={errors?.summary}
      />
      <TextArea
        label="Reason"
        name="reason"
        required
        rows={2}
        maxLength={MAX_SCOPE_NOTE}
        defaultValue={values?.reason ?? ""}
        error={errors?.reason}
      />
      <TextArea
        label="Impact"
        name="impact"
        required
        rows={2}
        maxLength={MAX_SCOPE_NOTE}
        hint="On the work, the dates or the people. No amounts."
        defaultValue={values?.impact ?? ""}
        error={errors?.impact}
      />
      <StatementFields initial={current} values={values} errors={errors} />
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      <SubmitButton pendingLabel="Raising…" className="sm:w-auto sm:self-start sm:px-5">
        Raise change request
      </SubmitButton>
      <Saved state={state} testId="scope-change-raised" />
    </form>
  );
}

/** Approve or reject a waiting request (never one's own). A rejection says why. */
export function ScopeDecisionForm({
  projectId,
  changeId,
}: {
  projectId: string;
  changeId: string;
}) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(
    decideScopeChangeAction,
    null,
  );
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const values = state && !state.ok ? state.values : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Decide the change"
      className="flex flex-col gap-3"
      data-testid="scope-decision-form"
    >
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="changeId" value={changeId} />
      <TextArea
        label="Reason"
        name="reason"
        rows={2}
        maxLength={MAX_SCOPE_NOTE}
        hint="Needed to reject."
        defaultValue={values?.reason ?? ""}
        error={errors?.reason}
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
      <Saved state={state} testId="scope-decided" />
    </form>
  );
}

/** "Withdraw" on one's own waiting request. */
export function WithdrawScopeChangeButton({
  projectId,
  changeId,
}: {
  projectId: string;
  changeId: string;
}) {
  const [state, formAction, pending] = useActionState<CompanyFormState, FormData>(
    decideScopeChangeAction,
    null,
  );
  return (
    <form action={formAction} onReset={keepForm(state)} className="flex flex-col items-start gap-1">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="changeId" value={changeId} />
      <input type="hidden" name="decision" value="withdrawn" />
      <Button type="submit" variant="outline" size="sm" disabled={pending}>
        {pending ? "Withdrawing…" : "Withdraw"}
      </Button>
      {state && !state.ok && state.formError ? (
        <span className="text-xs font-medium">{state.formError}</span>
      ) : null}
    </form>
  );
}
