"use client";

import { useState, useTransition } from "react";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { setCompanyLiraAction } from "@/server/lira/actions";

/**
 * Settings > Company > Lira (docs/LIRA_STAGE_1.md decision 3): the owner turns Lira on or off
 * for the company; it is off by default. Admins see the setting without the switch. The server
 * checks the owner role again and audits the change.
 */
export function LiraForm({
  enabled,
  canSwitch,
  connected,
  usage,
}: {
  enabled: boolean;
  canSwitch: boolean;
  connected: boolean;
  /** This month's questions and tokens, for owner and admin. */
  usage: { questions: number; tokens: number } | null;
}) {
  const [on, setOn] = useState(enabled);
  const [error, setError] = useState<string | undefined>();
  const [pending, startTransition] = useTransition();

  function save(next: boolean) {
    setError(undefined);
    startTransition(async () => {
      const result = await setCompanyLiraAction({ enabled: next });
      if (result.ok) setOn(result.enabled);
      else setError(result.message);
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm text-fg-muted">
        <li>
          Lira answers managers&apos; questions from the same records and screens they can open.
        </li>
        <li>
          It never sees full NIN, BVN, bank or RSA numbers. It can prepare a change as a card, and
          nothing changes until the person presses Confirm.
        </li>
        <li>
          Questions, with names and work details, are sent to an AI service hosted outside Nigeria.
          Turning Lira on is your company&apos;s choice, and your company tells its staff (the
          worker app&apos;s notice says so). Metalira&apos;s safeguards: the service is set to keep
          nothing (zero data retention) and not to train on it, and Metalira requires a data
          processing agreement with it.
        </li>
      </ul>

      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line p-4">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-base font-semibold" data-testid="lira-state">
            {on ? "Lira is on" : "Lira is off"}
          </span>
          <span className="text-sm text-fg-muted">
            {connected
              ? "Every manager sees Lira in the bottom-left corner of the screen while it is on."
              : "Lira isn't connected yet. Turning it on now lets managers use it as soon as it is."}
          </span>
        </span>
        {canSwitch ? (
          <Button
            type="button"
            variant={on ? "outline" : "default"}
            className="h-11 rounded-lg px-5"
            disabled={pending}
            onClick={() => save(!on)}
          >
            {pending ? "Saving…" : on ? "Turn Lira off" : "Turn Lira on"}
          </Button>
        ) : (
          <span className="text-sm text-fg-muted">Only an owner can change this.</span>
        )}
      </div>

      {usage ? (
        <p className="m-0 text-sm text-fg-muted tabular-nums" data-testid="lira-usage">
          This month: {usage.questions.toLocaleString("en-NG")}{" "}
          {usage.questions === 1 ? "question" : "questions"} ·{" "}
          {usage.tokens.toLocaleString("en-NG")} tokens
        </p>
      ) : null}

      <FormAlert message={error} />
    </div>
  );
}
