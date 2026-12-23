"use client";

import { useActionState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import type { LiraPickRow } from "@/lib/lira";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { applyRotationsAction } from "@/server/workforce/rotation-actions";
import { keepForm } from "@/lib/keep-form";

/**
 * Roster > Rotations, step two (slice L2.19): the people listed, each ticked; untick anyone, then
 * Apply. The server works every row out again and assigns only the ticked, unchanged ones, each
 * through roster.assign's checks. Nothing is published.
 */
export function ApplyRotationsForm({
  from,
  weeks,
  siteId,
  rows,
  pick,
}: {
  from: string;
  weeks: number;
  siteId: string | null;
  /** The stored rows (key, worker, pin), as JSON. */
  rows: string;
  pick: readonly LiraPickRow[];
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(applyRotationsAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Apply rotations"
      className="flex flex-col gap-4"
    >
      <input type="hidden" name="from" value={from} />
      <input type="hidden" name="weeks" value={String(weeks)} />
      <input type="hidden" name="siteId" value={siteId ?? ""} />
      <input type="hidden" name="rows" value={rows} />
      <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="rotation-rows">
        {pick.map((r) => (
          <li key={r.key}>
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-line p-3">
              <input
                type="checkbox"
                name="selected"
                value={r.key}
                defaultChecked
                className="mt-1 size-4 shrink-0"
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm font-semibold">{r.label}</span>
                <span className="text-sm">{r.after}</span>
                {r.note ? (
                  <span className="text-[13px] break-words text-fg-muted">{r.note}</span>
                ) : null}
              </span>
            </label>
          </li>
        ))}
      </ul>
      {state ? (
        state.ok ? (
          <p role="status" className="m-0 text-sm font-medium">
            {state.message}
          </p>
        ) : (
          <FormAlert message={state.formError} />
        )
      ) : null}
      <SubmitButton pendingLabel="Applying…" className="sm:self-start">
        Apply ticked rotations
      </SubmitButton>
    </form>
  );
}
