"use client";

import { useActionState, useState } from "react";
import { useFormStatus } from "react-dom";

import { Field, FormAlert, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import {
  archivePatternAction,
  createPatternAction,
  setWorkerRotationAction,
  stopWorkerRotationAction,
} from "@/server/workforce/rotation-actions";
import { keepForm } from "@/lib/keep-form";

/**
 * Rotation forms (slice L2.19): add a pattern from a preset or your own, archive one (Settings >
 * Rotation patterns), and set or stop a worker's rotation (the worker page). Each posts to its
 * Server Action, which checks the role, the Shifts module and the area again.
 */

function Submit({
  children,
  pendingLabel,
  variant = "default",
}: {
  children: React.ReactNode;
  pendingLabel: string;
  variant?: "default" | "outline" | "ghost";
}) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="sm" variant={variant} disabled={pending}>
      {pending ? pendingLabel : children}
    </Button>
  );
}

function Saved({ state }: { state: CompanyFormState }) {
  if (!state) return null;
  if (state.ok) {
    return (
      <span role="status" className="text-xs font-medium">
        {state.message}
      </span>
    );
  }
  return <FormAlert message={state.formError ?? Object.values(state.fieldErrors ?? {})[0]} />;
}

/** Slice 12.8d: asked for only once the database said nobody could approve the pay it changes. */
function NoApproverTick({ state }: { state: CompanyFormState }) {
  if (!state?.fieldErrors?.noApproverKnown) return null;
  return (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" name="noApproverKnown" className="mt-1 size-4 accent-foreground" />
      <span>I know that nobody can approve the pay this changes until someone else sets it.</span>
    </label>
  );
}

/** One preset as a single button: its name and cycle go as hidden fields. */
export function AddPresetPatternForm({
  name,
  cycle,
  label,
}: {
  name: string;
  cycle: string;
  label: string;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(createPatternAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label={`Add ${name}`}
      className="flex flex-wrap items-center gap-3"
    >
      <input type="hidden" name="name" value={name} />
      <input type="hidden" name="cycle" value={cycle} />
      <Submit pendingLabel="Adding…" variant="outline">
        {label}
      </Submit>
      <Saved state={state} />
    </form>
  );
}

export function AddPatternForm({
  defaultName,
  defaultCycle,
}: {
  defaultName: string;
  defaultCycle: string;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(createPatternAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Add your own pattern"
      className="flex flex-col gap-3"
    >
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] items-start gap-4">
        <Field
          label="Name"
          name="name"
          maxLength={80}
          defaultValue={state?.values?.name ?? defaultName}
          error={state?.fieldErrors?.name}
        />
        <Field
          label="Cycle"
          name="cycle"
          maxLength={120}
          defaultValue={state?.values?.cycle ?? defaultCycle}
          error={state?.fieldErrors?.cycle}
          hint="One letter a day: D day shift, N night shift, O off. Up to 84 days."
          className="font-mono"
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Submit pendingLabel="Adding…">Add pattern</Submit>
        <Saved state={state} />
      </div>
    </form>
  );
}

export function ArchivePatternForm({ patternId, inUse }: { patternId: string; inUse: number }) {
  const [state, action] = useActionState<CompanyFormState, FormData>(archivePatternAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-wrap items-center gap-3">
      <input type="hidden" name="patternId" value={patternId} />
      <Submit pendingLabel="Archiving…" variant="ghost">
        Archive
      </Submit>
      {inUse > 0 ? (
        <span className="text-xs text-fg-muted">
          Rotations on it keep running; no one new can start it.
        </span>
      ) : null}
      <Saved state={state} />
    </form>
  );
}

export interface PatternOption {
  id: string;
  name: string;
  summary: string;
  needsNightPost: boolean;
}

export function SetWorkerRotationForm({
  workerId,
  patterns,
  posts,
  tomorrow,
}: {
  workerId: string;
  patterns: readonly PatternOption[];
  posts: readonly { id: string; label: string }[];
  tomorrow: string;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(setWorkerRotationAction, null);
  const [patternId, setPatternId] = useState(state?.values?.patternId ?? patterns[0]?.id ?? "");
  const pattern = patterns.find((p) => p.id === patternId);
  const postOptions = posts.map((p) => ({ value: p.id, label: p.label }));
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Set a rotation"
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="workerId" value={workerId} />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] items-start gap-4">
        <SelectField
          label="Pattern"
          name="patternId"
          value={patternId}
          onChange={(e) => setPatternId(e.target.value)}
          options={patterns.map((p) => ({ value: p.id, label: `${p.name} · ${p.summary}` }))}
          error={state?.fieldErrors?.patternId}
        />
        <SelectField
          label={pattern?.needsNightPost ? "Day post" : "Post"}
          name="postId"
          defaultValue={state?.values?.postId ?? ""}
          placeholder="Choose a post"
          options={postOptions}
          error={state?.fieldErrors?.postId}
        />
        {pattern?.needsNightPost ? (
          <SelectField
            label="Night post"
            name="nightPostId"
            defaultValue={state?.values?.nightPostId ?? ""}
            placeholder="Choose a post"
            options={postOptions}
            error={state?.fieldErrors?.nightPostId}
          />
        ) : null}
        <Field
          label="Cycle starts"
          name="anchorDate"
          type="date"
          defaultValue={state?.values?.anchorDate ?? tomorrow}
          error={state?.fieldErrors?.anchorDate}
          hint="Day 1 of the pattern. Move it to move the off days."
        />
        <Field
          label="From"
          name="effectiveFrom"
          type="date"
          min={tomorrow}
          defaultValue={state?.values?.effectiveFrom ?? tomorrow}
          error={state?.fieldErrors?.effectiveFrom}
          hint="Tomorrow at the earliest. An earlier rotation ends the day before."
        />
      </div>
      <NoApproverTick state={state} />
      <div className="flex flex-wrap items-center gap-3">
        <Submit pendingLabel="Saving…">Save rotation</Submit>
        <Saved state={state} />
      </div>
    </form>
  );
}

export function StopWorkerRotationForm({ workerId, today }: { workerId: string; today: string }) {
  const [state, action] = useActionState<CompanyFormState, FormData>(
    stopWorkerRotationAction,
    null,
  );
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Stop the rotation"
      className="flex flex-wrap items-end gap-3"
    >
      <input type="hidden" name="workerId" value={workerId} />
      <Field
        label="Last day"
        name="lastDay"
        type="date"
        min={today}
        defaultValue={state?.values?.lastDay ?? today}
        error={state?.fieldErrors?.lastDay}
      />
      <NoApproverTick state={state} />
      <Submit pendingLabel="Stopping…" variant="outline">
        Stop rotation
      </Submit>
      <Saved state={state} />
    </form>
  );
}
