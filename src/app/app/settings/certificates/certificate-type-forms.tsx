"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";

import { Field, FormAlert, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { CERTIFICATE_SECTORS, SECTOR_LABELS } from "@/lib/certificates/presets";
import { keepForm } from "@/lib/keep-form";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import {
  addCertificatePresetAction,
  addRoleRequirementAction,
  archiveCertificateTypeAction,
  createCertificateTypeAction,
  removeRoleRequirementAction,
  updateCertificateTypeAction,
} from "@/server/people/certificate-actions";
import type { CertificateTypeView } from "@/server/people/certificates-data";

const SECTORS = CERTIFICATE_SECTORS.map((s) => ({ value: s, label: SECTOR_LABELS[s] }));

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

function TypeFields({ type, state }: { type?: CertificateTypeView; state: CompanyFormState }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] items-start gap-4">
      <Field
        label="Name"
        name="name"
        defaultValue={type?.name}
        maxLength={80}
        error={state?.fieldErrors?.name}
        placeholder="Guard training certificate"
      />
      <SelectField
        label="Sector"
        name="sector"
        defaultValue={type?.sector ?? "other"}
        options={SECTORS}
      />
      <Field
        label="Warn days before expiry"
        name="warnDays"
        type="number"
        min={1}
        max={180}
        defaultValue={String(type?.warnDays ?? 30)}
        error={state?.fieldErrors?.warnDays}
      />
      <div className="flex flex-col gap-2 pt-6 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" name="needsNumber" defaultChecked={type?.needsNumber ?? false} />
          Needs its number
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" name="needsFile" defaultChecked={type?.needsFile ?? true} />
          Needs a copy (file)
        </label>
      </div>
    </div>
  );
}

export function AddCertificateTypeForm() {
  const [state, action] = useActionState<CompanyFormState, FormData>(
    createCertificateTypeAction,
    null,
  );
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Add a certificate type"
      className="flex flex-col gap-3"
    >
      <TypeFields state={state} />
      <div className="flex flex-wrap items-center gap-3">
        <Submit pendingLabel="Adding…">Add type</Submit>
        <Saved state={state} />
      </div>
    </form>
  );
}

export function AddPresetForm({
  presets,
}: {
  presets: readonly { id: string; title: string; note: string }[];
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(
    addCertificatePresetAction,
    null,
  );
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Add a starter list"
      className="flex flex-col gap-3"
    >
      <SelectField
        label="Starter list"
        name="presetId"
        options={presets.map((p) => ({ value: p.id, label: p.title }))}
        hint="A starting point to edit, not a legal list. Confirm with an adviser."
      />
      <div className="flex flex-wrap items-center gap-3">
        <Submit variant="outline" pendingLabel="Adding…">
          Add the list
        </Submit>
        <Saved state={state} />
      </div>
    </form>
  );
}

/** One type: edit, archive or bring back, and the roles that need it. */
export function CertificateTypeCard({ type }: { type: CertificateTypeView }) {
  const [state, action] = useActionState<CompanyFormState, FormData>(
    updateCertificateTypeAction,
    null,
  );
  const [archiveState, archiveAction] = useActionState<CompanyFormState, FormData>(
    archiveCertificateTypeAction,
    null,
  );
  const [roleState, roleAction] = useActionState<CompanyFormState, FormData>(
    addRoleRequirementAction,
    null,
  );
  const [removeState, removeAction] = useActionState<CompanyFormState, FormData>(
    removeRoleRequirementAction,
    null,
  );
  const archived = type.status === "archived";
  return (
    <article
      className="flex flex-col gap-4 rounded-xl border border-line p-4"
      data-testid="certificate-type"
      aria-label={type.name}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="m-0 text-base font-semibold">
          {type.name}
          {archived ? (
            <span className="ml-2 text-sm font-normal text-fg-muted">Archived</span>
          ) : null}
        </h3>
        <form
          action={archiveAction}
          onReset={keepForm(archiveState)}
          className="flex items-center gap-2"
        >
          <input type="hidden" name="typeId" value={type.id} />
          {archived ? null : <input type="hidden" name="archive" value="on" />}
          <Submit variant="ghost" pendingLabel="Saving…">
            {archived ? "Bring back" : "Archive"}
          </Submit>
          <Saved state={archiveState} />
        </form>
      </div>
      {archived ? null : (
        <>
          <details>
            <summary className="cursor-pointer text-sm font-medium">Edit</summary>
            <form action={action} onReset={keepForm(state)} className="flex flex-col gap-3 pt-3">
              <input type="hidden" name="typeId" value={type.id} />
              <TypeFields type={type} state={state} />
              <div className="flex flex-wrap items-center gap-3">
                <Submit pendingLabel="Saving…">Save</Submit>
                <Saved state={state} />
              </div>
            </form>
          </details>
          <div className="flex flex-col gap-2">
            <p className="m-0 text-sm text-fg-muted">
              {type.roles.length === 0
                ? "No post role needs it yet. The rota warns when a role that needs it is staffed by someone without it."
                : "Roles that need it (the rota warns, it never blocks):"}
            </p>
            {type.roles.length > 0 ? (
              <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
                {type.roles.map((r) => (
                  <li key={r.id}>
                    <form
                      action={removeAction}
                      onReset={keepForm(removeState)}
                      className="flex items-center gap-1 rounded-full border border-line px-3 py-1 text-sm"
                    >
                      <input type="hidden" name="requirementId" value={r.id} />
                      {r.label}
                      <button
                        type="submit"
                        aria-label={`Remove ${r.label}`}
                        className="cursor-pointer border-0 bg-transparent p-0 text-fg-muted hover:text-foreground"
                      >
                        ×
                      </button>
                    </form>
                  </li>
                ))}
              </ul>
            ) : null}
            <Saved state={removeState} />
            <form
              action={roleAction}
              onReset={keepForm(roleState)}
              className="flex flex-wrap items-end gap-2"
            >
              <input type="hidden" name="typeId" value={type.id} />
              <Field
                label="Add a post role"
                name="role"
                maxLength={80}
                placeholder="Guard"
                error={roleState?.fieldErrors?.role}
              />
              <Submit variant="outline" pendingLabel="Adding…">
                Add role
              </Submit>
              <Saved
                state={
                  roleState?.ok
                    ? roleState
                    : roleState && !roleState.fieldErrors?.role
                      ? roleState
                      : null
                }
              />
            </form>
          </div>
        </>
      )}
    </article>
  );
}
