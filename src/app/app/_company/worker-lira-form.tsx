"use client";

import { useSay } from "@/components/words";
import { useState, useTransition } from "react";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { WORKER_LIRA_MAX_POOL } from "@/lib/worker-lira";
import { setWorkerLiraAction } from "@/server/lira/worker/settings-actions";

/**
 * Settings > Company > Lira > Lira for workers (slice 9.6): the owner's own switch, separate from
 * manager Lira, and the company's daily pool. Until the shipping gate opens it says what it waits
 * for and offers no switch; the server and the database refuse it too (MLWL8).
 */
export function WorkerLiraForm({
  enabled,
  dailyCap,
  canSwitch,
  waiting,
  usage,
}: {
  enabled: boolean;
  dailyCap: number;
  canSwitch: boolean;
  /** "Waiting for: …", or null once the gate is open. */
  waiting: string | null;
  usage: { today: number; month: number; pool: number; onPlan: boolean } | null;
}) {
  const say = useSay();
  const [on, setOn] = useState(enabled);
  const [cap, setCap] = useState(String(dailyCap));
  const [savedCap, setSavedCap] = useState(String(dailyCap));
  const [error, setError] = useState<string | undefined>();
  const [pending, startTransition] = useTransition();

  function save(next: boolean) {
    setError(undefined);
    startTransition(async () => {
      const result = await setWorkerLiraAction({ enabled: next, dailyCap: cap });
      if (result.ok) {
        setOn(result.enabled);
        setCap(String(result.dailyCap));
        setSavedCap(String(result.dailyCap));
      } else setError(result.message);
    });
  }

  return (
    <div
      className="flex flex-col gap-4 rounded-xl border border-line p-4"
      data-testid="worker-lira"
    >
      <div className="flex flex-col gap-1">
        <h3 className="m-0 text-base font-semibold">{say("Lira for {workers}")}</h3>
        <p className="m-0 text-sm text-fg-muted">
          {say(
            "{Workers} ask Lira about their own shifts, hours, leave and pay in the worker app: 5 questions a day and 30 a month each. Names are replaced by codes before anything is sent, it never sees another {worker}'s record, and each {worker} can switch it off for themselves. It is off unless you turn it on.",
          )}
        </p>
      </div>

      {waiting ? (
        <p
          className="m-0 rounded-lg bg-surface px-3 py-2.5 text-sm font-medium"
          data-testid="worker-lira-waiting"
          role="status"
        >
          {waiting}
        </p>
      ) : null}

      <div className="flex flex-wrap items-end gap-3">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-base font-semibold" data-testid="worker-lira-state">
            {on ? say("Lira for {workers} is on") : say("Lira for {workers} is off")}
          </span>
          {usage ? (
            <span className="text-sm text-fg-muted tabular-nums" data-testid="worker-lira-usage">
              Today: {usage.today.toLocaleString("en-NG")} of {usage.pool.toLocaleString("en-NG")} ·
              this month: {usage.month.toLocaleString("en-NG")}
              {usage.onPlan ? "" : " · not on your plan (Operations and Complete include it)"}
            </span>
          ) : null}
        </span>
        {canSwitch ? (
          <label className="flex w-40 flex-col gap-1 text-sm">
            <span className="text-fg-muted">Questions a day, whole company</span>
            <Input
              type="number"
              inputMode="numeric"
              min={1}
              max={WORKER_LIRA_MAX_POOL}
              value={cap}
              onChange={(event) => setCap(event.target.value)}
              className="h-11"
              disabled={pending}
            />
          </label>
        ) : null}
        {canSwitch && on && cap !== savedCap ? (
          <Button
            type="button"
            variant="outline"
            className="h-11 rounded-lg px-5"
            disabled={pending}
            onClick={() => save(true)}
          >
            Save limit
          </Button>
        ) : null}
        {canSwitch ? (
          <Button
            type="button"
            variant={on ? "outline" : "default"}
            className="h-11 rounded-lg px-5"
            disabled={pending || (!on && waiting !== null)}
            onClick={() => save(!on)}
          >
            {pending ? "Saving…" : on ? "Turn off" : "Turn on"}
          </Button>
        ) : (
          <span className="text-sm text-fg-muted">
            {say("Only an owner can turn Lira for {workers} on or off.")}
          </span>
        )}
      </div>

      <FormAlert message={error} />
    </div>
  );
}
