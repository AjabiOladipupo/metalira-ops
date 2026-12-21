"use client";

import { useActionState, useState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  ALL_MODULES_ON,
  SECTIONS,
  describeModulesChange,
  type SectionId,
  type Sections,
} from "@/lib/modules";
import { saveSections } from "@/server/identity/company-actions";

/**
 * Settings > Company > Modules (slice 12.0): Clients and billing, and Projects. Saved apart from
 * the module switches, so a refusal (contracts still running, invoices still unpaid) never holds
 * up the others. Turning one off asks first; the database checks everything again.
 */
export function SectionsForm({
  sections,
  locked = [],
}: {
  sections: Sections;
  /** Parts Metalira support removed; shown off, and can't be switched on here. */
  locked?: readonly string[];
}) {
  const [state, action] = useActionState(saveSections, null);
  const [next, setNext] = useState<Sections>(sections);
  const [confirming, setConfirming] = useState(false);

  const off = SECTIONS.filter((s) => sections[s.id] && !next[s.id]);
  const changed = SECTIONS.some((s) => sections[s.id] !== next[s.id]);
  const formError = state && !state.ok ? state.formError : undefined;

  function toggle(id: SectionId, on: boolean) {
    setConfirming(false);
    setNext((current) => ({ ...current, [id]: on }));
  }

  return (
    <form
      action={action}
      data-testid="sections-form"
      onSubmit={(event) => {
        if (off.length > 0 && !confirming) {
          event.preventDefault();
          setConfirming(true);
        }
      }}
      className="flex flex-col gap-5"
    >
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {SECTIONS.map((s) => (
          <li key={s.id}>
            <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line p-4">
              <input
                type="checkbox"
                name={s.id}
                checked={next[s.id]}
                disabled={locked.includes(s.id)}
                onChange={(event) => toggle(s.id, event.target.checked)}
                className="mt-0.5 size-[18px] shrink-0 accent-foreground"
              />
              <span className="flex flex-col gap-0.5">
                <span className="text-base font-semibold">{s.name}</span>
                <span className="text-sm text-fg-muted">{s.body}</span>
                {locked.includes(s.id) ? (
                  <span className="text-sm font-medium">
                    Turned off by Metalira support. Contact support to turn it back on.
                  </span>
                ) : null}
              </span>
            </label>
          </li>
        ))}
      </ul>

      {confirming ? (
        <div
          role="alertdialog"
          aria-labelledby="sections-confirm-title"
          className="flex flex-col gap-3 rounded-xl bg-surface p-4"
        >
          <p id="sections-confirm-title" className="m-0 text-[15px] font-semibold">
            {describeModulesChange(ALL_MODULES_ON, ALL_MODULES_ON, sections, next)}
          </p>
          <input type="hidden" name="confirmed" value="yes" />
          <div className="flex flex-wrap gap-3">
            <SubmitButton pendingLabel="Saving…" className="w-auto px-5">
              {off.length === 1 ? "Turn it off" : "Turn them off"}
            </SubmitButton>
            <Button
              type="button"
              variant="outline"
              className="h-11 rounded-lg px-4"
              onClick={() => setConfirming(false)}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      <FormAlert message={formError} />
      {confirming ? null : (
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton pendingLabel="Saving…" className="w-auto px-5" disabled={!changed}>
            Save parts of the app
          </SubmitButton>
          <p role="status" className="m-0 text-sm text-fg-muted">
            {changed ? null : "Both parts match what is saved."}
          </p>
        </div>
      )}
    </form>
  );
}
