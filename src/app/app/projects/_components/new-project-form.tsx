"use client";

import { labelInWords } from "@/lib/label-words";
import { useSay } from "@/components/words";
import { useActionState, useState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import {
  PROJECT_KINDS,
  PROJECT_KIND_HINTS,
  PROJECT_KIND_LABELS,
  inferContractId,
  type ProjectKind,
  type ProjectType,
} from "@/lib/projects";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { createProjectAction } from "@/server/projects/actions";
import { keepForm } from "@/lib/keep-form";

import type { ClientOption, Option } from "./project-forms";

/**
 * "New project" in one short step (slice PJ.S): name, who it's for and optional dates. The rest
 * is under "More options": kind, contract (the client's only live one is picked), site, manager
 * (you, unless you choose) and a description. Saves through the same `save_project` as before.
 */
export function NewProjectForm({
  billing = true,
  clients,
  contracts,
  sites,
  people,
}: {
  /** Slice 12.0: off, every new project is the company's own (internal). */
  billing?: boolean;
  clients: readonly Option[];
  contracts: readonly ClientOption[];
  sites: readonly ClientOption[];
  people: readonly Option[];
}) {
  const say = useSay();
  const [state, formAction] = useActionState<CompanyFormState, FormData>(createProjectAction, null);
  const values = state && !state.ok ? state.values : undefined;
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const [projectType, setProjectType] = useState<ProjectType>(
    !billing || values?.projectType === "internal" ? "internal" : "client",
  );
  const [clientId, setClientId] = useState(values?.clientId ?? "");
  const [kind, setKind] = useState<ProjectKind>(
    values?.kind === "digital" ? "digital" : "physical",
  );
  const theClient = projectType === "client" ? clientId : "";
  const clientContracts = theClient ? contracts.filter((c) => c.clientId === theClient) : [];
  const picked = inferContractId(
    contracts.map((c) => ({ id: c.value, clientId: c.clientId, live: c.live === true })),
    theClient || null,
  );
  const siteOptions = sites.filter((s) =>
    projectType === "internal" ? s.clientId === null : theClient !== "" && s.clientId === theClient,
  );

  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Add a project"
      data-testid="project-add-form"
      className="flex flex-col gap-4 rounded-xl border border-line bg-background p-5 shadow-[var(--shadow-card)]"
    >
      <Field
        label="Name"
        name="name"
        required
        maxLength={120}
        defaultValue={values?.name ?? ""}
        placeholder={say("Lekki {office} fit-out")}
        error={errors?.name}
      />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] items-start gap-4">
        {billing ? (
          <SelectField
            label="For"
            name="projectType"
            value={projectType}
            onChange={(e) => setProjectType(e.target.value as ProjectType)}
            options={[
              { value: "client", label: "A client" },
              { value: "internal", label: "Our own company (internal)" },
            ]}
            error={errors?.projectType}
          />
        ) : (
          <input type="hidden" name="projectType" value="internal" />
        )}
        {projectType === "client" ? (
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
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] items-start gap-4">
        <Field
          label="Start date (optional)"
          name="startDate"
          type="date"
          defaultValue={values?.startDate ?? ""}
          error={errors?.startDate}
        />
        <Field
          label="End date (optional)"
          name="targetDate"
          type="date"
          defaultValue={values?.targetDate ?? ""}
          error={errors?.targetDate}
        />
      </div>

      <details className="rounded-lg border border-line px-4 py-2">
        <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
          More options
        </summary>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] items-start gap-4 pt-2 pb-3">
          <SelectField
            label="Kind"
            name="kind"
            value={kind}
            onChange={(e) => setKind(e.target.value as ProjectKind)}
            options={PROJECT_KINDS.map((k) => ({ value: k, label: PROJECT_KIND_LABELS[k] }))}
            hint={labelInWords(PROJECT_KIND_HINTS[kind], say)}
            error={errors?.kind}
          />
          {projectType === "client" ? (
            <SelectField
              key={`contract-${theClient}`}
              label="Contract"
              name="contractId"
              defaultValue={values?.contractId ?? picked ?? ""}
              placeholder={theClient ? "No contract" : "Choose the client first"}
              options={clientContracts}
              hint="Needed to bill its stages. The client's only live contract is picked for you."
              error={errors?.contractId}
            />
          ) : null}
          {kind === "physical" ? (
            <SelectField
              key={`site-${projectType}-${theClient}`}
              label={projectType === "internal" ? say("{Office}") : say("{Site}")}
              name="siteId"
              defaultValue={values?.siteId ?? ""}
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
            defaultValue={values?.managerMembershipId ?? ""}
            placeholder="You"
            options={people}
            error={errors?.managerMembershipId}
          />
        </div>
      </details>

      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      <SubmitButton pendingLabel="Adding…" className="sm:w-auto sm:self-start sm:px-5">
        Add project
      </SubmitButton>
    </form>
  );
}
