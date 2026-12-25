"use client";

import { useActionState } from "react";

import { FormAlert } from "@/components/form";
import { useSay } from "@/components/words";
import { keepForm } from "@/lib/keep-form";
import { saveBranchLimitAction } from "@/server/identity/branch-limit-actions";

export function BranchLimitForm({
  membershipId,
  name,
  limited,
  siteIds,
  sites,
}: {
  membershipId: string;
  name: string;
  limited: boolean;
  siteIds: string[];
  sites: { id: string; name: string }[];
}) {
  const [state, action] = useActionState(saveBranchLimitAction, null);
  const say = useSay();
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label={say`{Branches} for ${name}`}
      className="flex max-w-md flex-col gap-2 rounded-lg border p-3"
      noValidate
    >
      <input type="hidden" name="membershipId" value={membershipId} />
      <h3 className="m-0 text-sm font-medium">{name}</h3>
      <p className="m-0 text-sm text-fg-muted">
        {limited
          ? say("Sees only the {branches} ticked.")
          : say("Sees the whole company. Tick {branches} to limit them.")}
      </p>
      <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
        <legend className="sr-only">{say("{Branches}")}</legend>
        {sites.map((site) => (
          <label key={site.id} className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              name="siteIds"
              value={site.id}
              defaultChecked={siteIds.includes(site.id)}
              className="size-5"
            />
            {site.name}
          </label>
        ))}
      </fieldset>
      {sites.length > 0 ? (
        <button
          type="submit"
          name="limited"
          value="yes"
          className="h-11 rounded-lg bg-foreground text-sm text-background"
        >
          {say("Limit to these {branches}")}
        </button>
      ) : null}
      {limited ? (
        <button
          type="submit"
          name="limited"
          value="no"
          className="h-11 rounded-lg border border-foreground text-sm"
        >
          Remove the limit
        </button>
      ) : null}
      <FormAlert message={state && !state.ok ? state.message : undefined} />
      {state?.ok ? (
        <p role="status" className="m-0 text-sm text-fg-muted">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
