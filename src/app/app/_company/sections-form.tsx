"use client";

import { InWords } from "@/components/words";
import { useActionState, useEffect, useRef, useState, useTransition } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import { waitingLines, type BillingWaiting } from "@/lib/billing-waiting";
import { keepForm } from "@/lib/keep-form";
import {
  ALL_MODULES_ON,
  SECTIONS,
  describeModulesChange,
  type SectionId,
  type Sections,
} from "@/lib/modules";
import { readBillingWaiting, saveSections } from "@/server/identity/company-actions";

/**
 * Settings > App and features > Modules (slice 12.0): Clients and billing, and Projects. Saved apart from
 * the module switches, so a refusal (contracts still running, invoices still unpaid) never holds
 * up the others. Turning one off asks first; the database checks everything again. Turning Clients
 * and billing off first reads what still waits there: it stays saved but isn't billed or chased, so
 * the person ticks that they saw it, and the figures are checked again at Confirm.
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
  const [waiting, setWaiting] = useState<BillingWaiting | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [reading, startReading] = useTransition();
  const latest = useRef(0);

  const off = SECTIONS.filter((s) => sections[s.id] && !next[s.id]);
  const changed = SECTIONS.some((s) => sections[s.id] !== next[s.id]);
  const formError = state && !state.ok ? state.formError : undefined;

  const billingOff = off.some((s) => s.id === "billing");

  function ask() {
    const request = ++latest.current;
    setReadFailed(false);
    if (!billingOff) {
      setWaiting(null);
      setConfirming(true);
      return;
    }
    startReading(async () => {
      const read = await readBillingWaiting();
      if (request !== latest.current) return;
      setWaiting(read);
      setReadFailed(read === null);
      setConfirming(read !== null);
    });
  }

  // The figures moved between the warning and Confirm: show the ones that hold now.
  const stale = state && !state.ok && state.fieldErrors?.waiting !== undefined ? state : null;
  const refreshed = useRef<typeof stale>(null);
  useEffect(() => {
    if (!stale || refreshed.current === stale) return;
    refreshed.current = stale;
    const request = ++latest.current;
    startReading(async () => {
      const read = await readBillingWaiting();
      if (request === latest.current && read) setWaiting(read);
    });
  }, [stale]);

  function toggle(id: SectionId, on: boolean) {
    latest.current += 1;
    setReadFailed(false);
    setConfirming(false);
    setNext((current) => ({ ...current, [id]: on }));
  }

  return (
    <form
      action={action}
      onReset={keepForm(state)}
      data-testid="sections-form"
      onSubmit={(event) => {
        if (off.length > 0 && !confirming) {
          event.preventDefault();
          ask();
        }
      }}
      className="flex flex-col gap-5"
    >
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {SECTIONS.map((s) => (
          <li key={s.id}>
            <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line p-4">
              <input
                data-kept
                type="checkbox"
                name={s.id}
                checked={next[s.id]}
                disabled={locked.includes(s.id)}
                onChange={(event) => toggle(s.id, event.target.checked)}
                className="mt-0.5 size-[18px] shrink-0 accent-foreground"
              />
              <span className="flex flex-col gap-0.5">
                <span className="text-base font-semibold">{s.name}</span>
                <span className="text-sm text-fg-muted">
                  <InWords text={s.body} />
                </span>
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
          {billingOff && waiting && waiting.items.length > 0 ? (
            <div className="flex flex-col gap-3" data-testid="billing-waiting">
              <p className="m-0 text-sm font-medium">Still waiting in Clients and billing:</p>
              <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm">
                {waitingLines(waiting).map((line) => (
                  <li key={line}>{line}.</li>
                ))}
              </ul>
              <p className="m-0 text-sm">
                All of it stays saved, but none of it is billed or chased while Clients and billing
                is off.
              </p>
              <input type="hidden" name="waitingSeen" value={waiting.digest} />
              {waiting.workKobo !== null ? (
                <input type="hidden" name="workKobo" value={waiting.workKobo} />
              ) : null}
              {waiting.pendingKobo !== null ? (
                <input type="hidden" name="pendingKobo" value={waiting.pendingKobo} />
              ) : null}
              <label
                key={waiting.digest}
                className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium"
              >
                <input
                  type="checkbox"
                  name="waitingAccepted"
                  required
                  className="size-[18px] shrink-0 accent-foreground"
                />
                I&apos;ve seen what is waiting
              </label>
            </div>
          ) : null}
          <div className="flex flex-wrap gap-3">
            <SubmitButton pendingLabel="Saving…" className="w-auto px-5">
              {off.length === 1 ? "Turn it off" : "Turn them off"}
            </SubmitButton>
            <Button
              type="button"
              variant="outline"
              className="h-11 rounded-lg px-4"
              onClick={() => {
                latest.current += 1;
                setConfirming(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      <FormAlert
        message={
          readFailed
            ? "What is waiting in Clients and billing couldn't be read. Try again in a minute."
            : formError
        }
      />
      {confirming ? null : (
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton
            pendingLabel="Saving…"
            className="w-auto px-5"
            disabled={!changed || reading}
          >
            Save parts of the app
          </SubmitButton>
          <p role="status" className="m-0 text-sm text-fg-muted">
            {reading
              ? "Checking what is waiting…"
              : changed
                ? null
                : "Both parts match what is saved."}
          </p>
        </div>
      )}
    </form>
  );
}
