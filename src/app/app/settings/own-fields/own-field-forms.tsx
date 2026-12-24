"use client";

import { ArrowDown, ArrowUp } from "lucide-react";
import { useActionState, useId, useState } from "react";
import { useFormStatus } from "react-dom";

import { Field, FormAlert, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { keepForm } from "@/lib/keep-form";
import {
  OWN_FIELD_FILTER_LIMIT,
  OWN_FIELD_KINDS,
  OWN_FIELD_KIND_LABELS,
  OWN_FIELD_VISIBILITY_LABELS,
  type OwnField,
} from "@/lib/own-fields";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { moveOwnFieldAction, saveOwnFieldAction } from "@/server/people/own-fields-actions";

const KINDS = OWN_FIELD_KINDS.map((k) => ({ value: k, label: OWN_FIELD_KIND_LABELS[k] }));

function Submit({
  children,
  variant = "default",
}: {
  children: string;
  variant?: "default" | "outline" | "ghost";
}) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant={variant} disabled={pending} className="h-11 rounded-lg px-4">
      {pending ? "Saving…" : children}
    </Button>
  );
}

function Said({ state }: { state: CompanyFormState }) {
  if (!state) return null;
  if (state.ok) {
    return (
      <span role="status" className="text-sm font-medium">
        {state.message}
      </span>
    );
  }
  return <FormAlert message={state.formError} />;
}

function Inputs({
  field,
  canHr,
  state,
}: {
  field?: OwnField;
  canHr: boolean;
  state: CompanyFormState;
}) {
  const [kind, setKind] = useState<string>(field?.kind ?? "text");
  const [visibility, setVisibility] = useState<string>(field?.visibility ?? "open");
  const choicesId = useId();
  const errors = state?.fieldErrors;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] items-start gap-4">
        <Field
          label="Name"
          name="name"
          defaultValue={field?.name}
          maxLength={60}
          required
          autoComplete="off"
          placeholder="Uniform size"
          error={errors?.name}
        />
        <SelectField
          label="Kind"
          name="kind"
          value={kind}
          onChange={(e) => setKind(e.currentTarget.value)}
          options={KINDS}
          hint={field ? "Fixed once somebody has an answer." : undefined}
          error={errors?.kind}
        />
        {canHr ? (
          <SelectField
            label="Who sees it"
            name="visibility"
            value={visibility}
            onChange={(e) => setVisibility(e.currentTarget.value)}
            options={[
              { value: "open", label: OWN_FIELD_VISIBILITY_LABELS.open },
              { value: "hr", label: "HR only (owner, super admin, HR)" },
            ]}
            hint={
              field?.visibility === "hr"
                ? "Stays HR only once somebody has an answer. The person doesn't see it in the app, but it is in a copy of their own data if they ask for one."
                : "HR only: other managers never see it. The person doesn't see it in the app, but it is in a copy of their own data if they ask for one."
            }
            error={errors?.visibility}
          />
        ) : (
          <input type="hidden" name="visibility" value="open" />
        )}
      </div>
      {kind === "choice" ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={choicesId} className="text-[13px] font-medium">
            Choices, one on each line
          </label>
          <textarea
            id={choicesId}
            name="choices"
            rows={5}
            defaultValue={field?.choices.join("\n")}
            placeholder={"Small\nMedium\nLarge"}
            aria-invalid={errors?.choices ? true : undefined}
            aria-describedby={`${choicesId}-note`}
            className="w-full rounded-lg border border-line bg-background px-3 py-2.5 text-[15px] text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal"
          />
          <p
            id={`${choicesId}-note`}
            className={errors?.choices ? "m-0 text-xs font-medium" : "m-0 text-xs text-fg-muted"}
          >
            {errors?.choices ?? "Up to 50."}
          </p>
        </div>
      ) : null}
      {field?.visibility === "open" && visibility === "hr" ? (
        <p role="status" className="m-0 text-sm font-medium">
          Admins can still see this name in older history. For something private, add a new field.
        </p>
      ) : null}
      {visibility === "hr" ? (
        <p className="m-0 text-sm text-fg-muted">
          The People list can&apos;t be filtered by an HR-only field: the answer would be in the
          page&apos;s address.
        </p>
      ) : (
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="checkbox"
            name="isFilter"
            defaultChecked={field?.isFilter ?? false}
            className="size-4"
          />
          Filter the People list by it (up to {OWN_FIELD_FILTER_LIMIT} fields)
        </label>
      )}
    </div>
  );
}

export function AddOwnFieldForm({ canHr }: { canHr: boolean }) {
  const [state, action] = useActionState<CompanyFormState, FormData>(saveOwnFieldAction, null);
  // A new, empty form after each field that was added.
  const [added, setAdded] = useState({ state, n: 0 });
  if (state !== added.state) setAdded({ state, n: added.n + (state?.ok ? 1 : 0) });
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Add a field"
      className="flex flex-col gap-4"
    >
      <Inputs key={added.n} canHr={canHr} state={state?.ok ? null : state} />
      <div className="flex flex-wrap items-center gap-3">
        <Submit>Add field</Submit>
        <Said state={state} />
      </div>
    </form>
  );
}

/** One field: what it is, its place in the order, edit, and archive or bring back. */
export function OwnFieldCard({
  field,
  canHr,
  first,
  last,
}: {
  field: OwnField;
  canHr: boolean;
  first: boolean;
  last: boolean;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(saveOwnFieldAction, null);
  const [archiveState, archiveAction] = useActionState<CompanyFormState, FormData>(
    saveOwnFieldAction,
    null,
  );
  const [moveState, moveAction] = useActionState<CompanyFormState, FormData>(
    moveOwnFieldAction,
    null,
  );
  const [editing, setEditing] = useState(false);
  const editId = useId();
  return (
    <article
      aria-label={field.name}
      data-testid="own-field"
      className="flex flex-col gap-2 rounded-xl border border-line px-4 py-2.5"
    >
      {/* One row on a desktop: what it is, then what can be done with it. Two on a phone. */}
      <div className="flex flex-col gap-x-4 gap-y-1 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="m-0 text-base font-semibold break-words">{field.name}</h3>
          <p className="m-0 text-sm break-words text-fg-muted">
            {OWN_FIELD_KIND_LABELS[field.kind]}
            {field.kind === "choice" ? `: ${field.choices.join(", ")}` : ""} ·{" "}
            {OWN_FIELD_VISIBILITY_LABELS[field.visibility]}
            {field.isFilter ? " · Filter" : ""}
          </p>
        </div>
        <div className="-ml-3 flex shrink-0 items-center gap-1 sm:ml-0">
          {field.archived || (first && last) ? null : (
            <form action={moveAction} onReset={keepForm(moveState)} className="flex gap-1">
              <input type="hidden" name="fieldId" value={field.id} />
              <Button
                type="submit"
                name="direction"
                value="up"
                variant="ghost"
                size="icon"
                className="size-11"
                disabled={first}
                aria-label={`Move ${field.name} up`}
              >
                <ArrowUp strokeWidth={1.75} aria-hidden />
              </Button>
              <Button
                type="submit"
                name="direction"
                value="down"
                variant="ghost"
                size="icon"
                className="size-11"
                disabled={last}
                aria-label={`Move ${field.name} down`}
              >
                <ArrowDown strokeWidth={1.75} aria-hidden />
              </Button>
            </form>
          )}
          {field.archived ? null : (
            <Button
              type="button"
              variant="ghost"
              className="h-11 rounded-lg px-3"
              aria-expanded={editing}
              aria-controls={editId}
              onClick={() => setEditing(!editing)}
            >
              Edit
            </Button>
          )}
          <form action={archiveAction} onReset={keepForm(archiveState)}>
            <input type="hidden" name="fieldId" value={field.id} />
            <input type="hidden" name="name" value={field.name} />
            <input type="hidden" name="kind" value={field.kind} />
            <input type="hidden" name="visibility" value={field.visibility} />
            <input type="hidden" name="choices" value={field.choices.join("\n")} />
            {field.isFilter ? <input type="hidden" name="isFilter" value="on" /> : null}
            {field.archived ? null : <input type="hidden" name="archive" value="on" />}
            <Submit variant="ghost">{field.archived ? "Bring back" : "Archive"}</Submit>
          </form>
        </div>
      </div>
      {moveState && !moveState.ok ? <Said state={moveState} /> : null}
      {archiveState?.ok ? null : (
        <FormAlert
          message={
            archiveState?.formError ?? Object.values(archiveState?.fieldErrors ?? {}).find(Boolean)
          }
        />
      )}
      {field.archived ? null : (
        <div id={editId} hidden={!editing}>
          <form
            action={action}
            onReset={keepForm(state)}
            aria-label={`Edit ${field.name}`}
            className="flex flex-col gap-4 pt-2 pb-1.5"
          >
            <input type="hidden" name="fieldId" value={field.id} />
            <Inputs field={field} canHr={canHr} state={state?.ok ? null : state} />
            <div className="flex flex-wrap items-center gap-3">
              <Submit>Save</Submit>
              <Said state={state} />
            </div>
          </form>
        </div>
      )}
    </article>
  );
}
