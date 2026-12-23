"use client";

import { labelInWords } from "@/lib/label-words";
import { useSay } from "@/components/words";
import { useActionState, useId, useState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  PROJECT_KINDS,
  PROJECT_KIND_HINTS,
  PROJECT_KIND_LABELS,
  PROJECT_STATUSES,
  PROJECT_STATUS_LABELS,
  PROJECT_TYPES,
  PROJECT_TYPE_LABELS,
  type ProjectKind,
  type ProjectStatus,
  type ProjectType,
} from "@/lib/projects";
import { cn } from "@/lib/utils";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import {
  createProjectAction,
  setProjectMemberAction,
  setProjectWorkAction,
  updateProjectAction,
} from "@/server/projects/actions";
import { keepForm } from "@/lib/keep-form";

/**
 * The Projects forms (slice 8.0, docs/PHASE_8.md "What 8.0 built"): add or edit a project, add
 * or remove a member, tag or untag work. Each posts to a Server Action that goes through
 * `mutate()`; the database checks everything again.
 */

const GRID = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] items-start gap-4";

export interface Option {
  value: string;
  label: string;
}

/** A contract or a site with the client it belongs to (null for an office). */
export interface ClientOption extends Option {
  clientId: string | null;
  /** A live contract (slice PJ.S: a client's only live contract is picked for a new project). */
  live?: boolean;
}

export interface ProjectFormValues {
  id: string;
  name: string;
  projectType: ProjectType;
  kind: ProjectKind;
  clientId: string | null;
  contractId: string | null;
  siteId: string | null;
  managerMembershipId: string | null;
  description: string | null;
  startDate: string | null;
  targetDate: string | null;
  status: ProjectStatus;
}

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
}: {
  label: string;
  name: string;
  defaultValue: string;
  error?: string;
  hint?: string;
}) {
  const id = useId();
  const note = error ?? hint;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">
        {label}
      </label>
      <textarea
        id={id}
        name={name}
        rows={3}
        maxLength={1000}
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

/**
 * Add a project, or edit one. A project's client and type are set once (MLPJ1), so the edit form
 * shows them as text. Contracts and sites follow the client; an internal project's site is one
 * of the company's offices; a digital project has no site.
 */
export function ProjectForm({
  project,
  billing = true,
  clients,
  contracts,
  sites,
  people,
  clientName,
}: {
  /** The project being edited; absent when adding one. */
  project?: ProjectFormValues;
  /** Slice 12.0: off, a client's contract and site aren't shown, and the database keeps them. */
  billing?: boolean;
  clients: readonly Option[];
  contracts: readonly ClientOption[];
  /** Client sites (clientId set) and offices (clientId null), in use and not placeholders. */
  sites: readonly ClientOption[];
  /** Managers who may manage a project (they run projects). */
  people: readonly Option[];
  /** The edited project's client, for the read-only line. */
  clientName?: string;
}) {
  const say = useSay();
  const editing = project !== undefined;
  const [state, formAction] = useActionState<CompanyFormState, FormData>(
    editing ? updateProjectAction : createProjectAction,
    null,
  );
  const values = state && !state.ok ? state.values : undefined;
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const [projectType, setProjectType] = useState<ProjectType>(
    project?.projectType ?? (values?.projectType === "internal" ? "internal" : "client"),
  );
  const [clientId, setClientId] = useState<string>(project?.clientId ?? values?.clientId ?? "");
  const [kind, setKind] = useState<ProjectKind>(
    project?.kind ?? (values?.kind === "digital" ? "digital" : "physical"),
  );
  const theClient = projectType === "client" ? clientId : "";
  const contractOptions = theClient ? contracts.filter((c) => c.clientId === theClient) : [];
  const siteOptions = sites.filter((s) =>
    projectType === "internal" ? s.clientId === null : theClient !== "" && s.clientId === theClient,
  );
  const pick = (name: keyof ProjectFormValues, fallback = "") =>
    values?.[name] ?? (project?.[name] as string | null | undefined) ?? fallback;

  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label={editing ? "Project details" : "Add a project"}
      data-testid={editing ? "project-edit-form" : "project-add-form"}
      className="flex flex-col gap-4"
    >
      {editing ? <input type="hidden" name="projectId" value={project.id} /> : null}
      <div className={GRID}>
        <Field
          label="Name"
          name="name"
          required
          maxLength={120}
          defaultValue={pick("name")}
          placeholder={say("Lekki {office} fit-out")}
          error={errors?.name}
        />
        {editing && !billing ? null : editing ? (
          <div className="flex flex-col gap-1.5 text-sm">
            <span className="text-[13px] font-medium">For</span>
            <span className="flex min-h-11 items-center">
              {project.projectType === "internal"
                ? "Internal (the company's own)"
                : `Client: ${clientName ?? "Not found"}`}
            </span>
          </div>
        ) : (
          <SelectField
            label="For"
            name="projectType"
            value={projectType}
            onChange={(e) => setProjectType(e.target.value as ProjectType)}
            options={PROJECT_TYPES.map((t) => ({ value: t, label: PROJECT_TYPE_LABELS[t] }))}
            hint="Set once. An internal project is the company's own work."
            error={errors?.projectType}
          />
        )}
        {!editing && projectType === "client" ? (
          <SelectField
            label="Client"
            name="clientId"
            required
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            placeholder={clients.length === 0 ? "No clients yet" : "Choose a client"}
            options={clients}
            error={errors?.clientId}
          />
        ) : null}
        <SelectField
          label="Kind"
          name="kind"
          value={kind}
          onChange={(e) => setKind(e.target.value as ProjectKind)}
          options={PROJECT_KINDS.map((k) => ({ value: k, label: PROJECT_KIND_LABELS[k] }))}
          hint={labelInWords(PROJECT_KIND_HINTS[kind], say)}
          error={errors?.kind}
        />
        {projectType === "client" && billing ? (
          <SelectField
            key={`contract-${theClient}`}
            label="Contract (optional)"
            name="contractId"
            defaultValue={pick("contractId")}
            placeholder={theClient ? "No contract" : "Choose the client first"}
            options={contractOptions}
            error={errors?.contractId}
          />
        ) : null}
        {kind === "physical" && (billing || projectType === "internal") ? (
          <SelectField
            key={`site-${projectType}-${theClient}`}
            label={
              projectType === "internal" ? say("{Office} (optional)") : say("{Site} (optional)")
            }
            name="siteId"
            defaultValue={pick("siteId")}
            placeholder={
              projectType === "client" && !theClient
                ? "Choose the client first"
                : siteOptions.length === 0
                  ? "None in use"
                  : say("No {site}")
            }
            options={siteOptions}
            error={errors?.siteId}
          />
        ) : null}
        <SelectField
          label="Project manager"
          name="managerMembershipId"
          defaultValue={pick("managerMembershipId")}
          placeholder={editing ? "Choose a manager" : "You"}
          options={people}
          error={errors?.managerMembershipId}
        />
        <SelectField
          label="Status"
          name="status"
          defaultValue={pick("status", "planning")}
          options={PROJECT_STATUSES.map((s) => ({ value: s, label: PROJECT_STATUS_LABELS[s] }))}
          error={errors?.status}
        />
        <Field
          label="Start date (optional)"
          name="startDate"
          type="date"
          defaultValue={pick("startDate")}
          error={errors?.startDate}
        />
        <Field
          label="End date (optional)"
          name="targetDate"
          type="date"
          defaultValue={pick("targetDate")}
          error={errors?.targetDate}
        />
      </div>
      <TextArea
        label="What it is (optional)"
        name="description"
        defaultValue={pick("description")}
        hint="Plain words, up to 1,000 characters. No phone numbers or account numbers."
        error={errors?.description}
      />
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      <SubmitButton
        pendingLabel={editing ? "Saving…" : "Adding…"}
        className="sm:w-auto sm:self-start sm:px-5"
      >
        {editing ? "Save" : "Add project"}
      </SubmitButton>
      <Saved state={state} testId="project-saved" />
    </form>
  );
}

/** "Add to project": one manager of the company. */
export function AddMemberForm({
  projectId,
  people,
}: {
  projectId: string;
  people: readonly Option[];
}) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(
    setProjectMemberAction,
    null,
  );
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Add a member"
      className="flex flex-col gap-3"
      data-testid="add-member-form"
    >
      <input type="hidden" name="projectId" value={projectId} />
      <div className={GRID}>
        <SelectField
          label="Who"
          name="membershipId"
          required
          placeholder={people.length === 0 ? "Everyone is on it" : "Choose a manager"}
          options={people}
          error={errors?.membershipId}
        />
      </div>
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      <SubmitButton pendingLabel="Adding…" className="sm:w-auto sm:self-start sm:px-5">
        Add to project
      </SubmitButton>
      <Saved state={state} testId="member-saved" />
    </form>
  );
}

/** "Remove" on one member's row. */
export function RemoveMemberButton({
  projectId,
  membershipId,
  name,
}: {
  projectId: string;
  membershipId: string;
  name: string;
}) {
  const [state, formAction, pending] = useActionState<CompanyFormState, FormData>(
    setProjectMemberAction,
    null,
  );
  return (
    <form action={formAction} onReset={keepForm(state)} className="flex flex-col items-end gap-1">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="membershipId" value={membershipId} />
      <input type="hidden" name="remove" value="yes" />
      <Button
        type="submit"
        variant="outline"
        size="sm"
        disabled={pending}
        aria-label={`Remove ${name} from the project`}
      >
        {pending ? "Removing…" : "Remove"}
      </Button>
      {state && !state.ok && state.formError ? (
        <span className="text-xs font-medium">{state.formError}</span>
      ) : null}
    </form>
  );
}

/**
 * "Tag work": the approved work at the project's site (or under its contract) in a date range
 * counts on the project. Untag takes back only this project's work.
 */
export function TagWorkForm({
  projectId,
  today,
  where,
}: {
  projectId: string;
  today: string;
  /** "at Lekki site" or "under the Lekki contract", for the hint. */
  where: string;
}) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(
    setProjectWorkAction,
    null,
  );
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const values = state && !state.ok ? state.values : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Tag work"
      className="flex flex-col gap-3"
      data-testid="tag-work-form"
    >
      <input type="hidden" name="projectId" value={projectId} />
      <p className="m-0 text-sm text-fg-muted">
        Approved work {where} in these days counts on this project. Work already on another project
        stays there. Days paid in a released payroll run keep their tag. Up to a year at a time.
      </p>
      <div className={GRID}>
        <Field
          label="First day"
          name="from"
          type="date"
          required
          max={today}
          defaultValue={values?.from ?? ""}
          error={errors?.from}
        />
        <Field
          label="Last day"
          name="to"
          type="date"
          required
          max={today}
          defaultValue={values?.to ?? today}
          error={errors?.to}
        />
        <SelectField
          label="Do"
          name="untag"
          defaultValue={values?.untag ?? "no"}
          options={[
            { value: "no", label: "Tag the work" },
            { value: "yes", label: "Untag this project's work" },
          ]}
          error={errors?.untag}
        />
      </div>
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      <SubmitButton pendingLabel="Saving…" className="sm:w-auto sm:self-start sm:px-5">
        Save
      </SubmitButton>
      <Saved state={state} testId="work-tagged" />
    </form>
  );
}
