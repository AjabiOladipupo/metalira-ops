"use client";

import { useSay } from "@/components/words";
import type { Say } from "@/lib/words";
import { useActionState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { createDepartmentAction, updateDepartmentAction } from "@/server/people/actions";
import type { DepartmentSummary, Option } from "@/server/people/people-data";
import { keepForm, useFormKey } from "@/lib/keep-form";

import { fieldValue } from "../../_company/form-footer";

const GRID = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] items-end gap-4";

/** Adds a department, with its head and what it sits under if chosen. */
export function AddDepartmentForm({ heads, parents }: { heads: Option[]; parents: Option[] }) {
  const [state, action] = useActionState(createDepartmentAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const defaults = {
    name: fieldValue(state, "name", ""),
    headWorkerId: fieldValue(state, "headWorkerId", ""),
    parentId: fieldValue(state, "parentId", ""),
  };
  const formKey = useFormKey(state, JSON.stringify(state));
  return (
    <form
      key={formKey}
      action={action}
      onReset={keepForm(state)}
      noValidate
      aria-label="Add department"
      className="flex flex-col gap-4 rounded-xl bg-surface p-4 sm:p-5"
    >
      <div className={GRID}>
        <Field
          label="New department"
          name="name"
          placeholder="Security services"
          required
          defaultValue={defaults.name}
          error={errors?.name}
        />
        <SelectField
          label="Head"
          name="headWorkerId"
          placeholder="No head yet"
          options={heads}
          defaultValue={defaults.headWorkerId}
          error={errors?.headWorkerId}
        />
        <SelectField
          label="Sits under"
          name="parentId"
          placeholder="Nothing, it's at the top"
          options={parents}
          defaultValue={defaults.parentId}
          error={errors?.parentId}
        />
      </div>
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Adding…" className="w-auto px-5">
          Add department
        </SubmitButton>
        <p role="status" className="m-0 text-sm text-fg-muted">
          {state?.ok ? state.message : null}
        </p>
      </div>
    </form>
  );
}

const employees = (say: Say, n: number) =>
  `${n.toLocaleString("en-NG")} ${n === 1 ? say("{employee}") : say("{employees}")}`;

/** Renames a department, changes its head or moves it under another (slice 12.6). */
export function DepartmentRowForm({
  department,
  heads,
  parents,
}: {
  department: Pick<
    DepartmentSummary,
    "id" | "name" | "headWorkerId" | "parentId" | "updatedAt" | "count" | "totalCount"
  >;
  heads: Option[];
  /** The departments this one may sit under. */
  parents: Option[];
}) {
  const say = useSay();
  const [state, action] = useActionState(updateDepartmentAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const defaults = {
    name: fieldValue(state, "name", department.name),
    headWorkerId: fieldValue(state, "headWorkerId", department.headWorkerId),
    parentId: fieldValue(state, "parentId", department.parentId),
  };
  const formKey = useFormKey(state, JSON.stringify(defaults));
  return (
    <form
      key={formKey}
      action={action}
      onReset={keepForm(state)}
      noValidate
      aria-label={`Department ${department.name}`}
      className="flex flex-col gap-3 border-t border-line pt-5"
    >
      <input type="hidden" name="departmentId" value={department.id} />
      {/* After a refusal this stays what the shown values were filled from, never a newer one. */}
      <input
        type="hidden"
        name="expectedUpdatedAt"
        value={fieldValue(state, "expectedUpdatedAt", department.updatedAt)}
      />
      <div className={GRID}>
        <Field
          label="Name"
          name="name"
          required
          hint={
            department.totalCount > department.count
              ? `${employees(say, department.count)} · ${employees(say, department.totalCount)} with those under it`
              : employees(say, department.count)
          }
          defaultValue={defaults.name}
          error={errors?.name}
        />
        <SelectField
          label="Head"
          name="headWorkerId"
          placeholder="No head yet"
          options={heads}
          defaultValue={defaults.headWorkerId}
          error={errors?.headWorkerId}
        />
        <SelectField
          label="Sits under"
          name="parentId"
          placeholder="Nothing, it's at the top"
          options={parents}
          defaultValue={defaults.parentId}
          error={errors?.parentId}
        />
      </div>
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Saving…" className="w-auto px-5">
          Save
        </SubmitButton>
        <p role="status" className="m-0 text-sm text-fg-muted">
          {state?.ok ? state.message : null}
        </p>
      </div>
    </form>
  );
}
