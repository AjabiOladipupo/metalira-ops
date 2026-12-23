"use client";

import { useState, useTransition } from "react";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { setAlertHoursAction } from "@/server/chat/settings-actions";

const FIELD =
  "h-11 rounded-lg border border-line bg-background px-3 text-base text-foreground disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-signal";

/** Settings > App and features > Team chat (slice 14.5): when people with no rota may get phone alerts. */
export function AlertHoursForm({
  from: savedFrom,
  to: savedTo,
  canChange,
}: {
  from: string;
  to: string;
  canChange: boolean;
}) {
  const [from, setFrom] = useState(savedFrom);
  const [to, setTo] = useState(savedTo);
  const [error, setError] = useState<string | undefined>();
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();
  return (
    <form
      className="flex flex-col gap-3 border-t border-line pt-5"
      data-testid="alert-hours"
      onSubmit={(event) => {
        event.preventDefault();
        setError(undefined);
        setSaved(false);
        startTransition(async () => {
          const result = await setAlertHoursAction({ from, to });
          if (result.ok) setSaved(true);
          else setError(result.message);
        });
      }}
    >
      <div className="flex flex-col gap-1">
        <h3 className="m-0 text-base font-semibold">Working hours for phone alerts</h3>
        <p className="m-0 max-w-2xl text-sm text-fg-muted">
          People on the phone app get alerts around their own shifts. These hours are for those with
          no shifts on the rota, on your company&apos;s working days. They change nothing about pay
          or attendance.
        </p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          From
          <input
            data-kept
            type="time"
            required
            value={from}
            disabled={!canChange || pending}
            onChange={(event) => setFrom(event.target.value)}
            className={FIELD}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          To
          <input
            data-kept
            type="time"
            required
            value={to}
            disabled={!canChange || pending}
            onChange={(event) => setTo(event.target.value)}
            className={FIELD}
          />
        </label>
        {canChange ? (
          <Button type="submit" variant="outline" className="h-11" disabled={pending}>
            Save
          </Button>
        ) : null}
      </div>
      <p role="status" className={saved ? "m-0 text-sm font-medium" : "sr-only"}>
        {saved ? "Hours saved." : null}
      </p>
      <FormAlert message={error} />
    </form>
  );
}
