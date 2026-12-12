"use client";

import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { WORKER_LIRA_NOTICE, workerLiraMessages as copy } from "@/lib/messages/worker-lira";
import { recordWorkerLiraChoiceAction } from "@/server/lira/worker/choice-actions";

import { WorkerLiraNoticeText } from "./worker-lira-notice";

/**
 * Me -> Lira's panel (slice 9.6): the notice with "I have read this" (recorded with its version; a
 * notice, not consent), and the worker's own switch, which takes effect at once. 390px first,
 * 52px buttons.
 */
export function WorkerLiraSettings({
  available,
  readOn,
  switchedOff,
  usedToday,
  usedMonth,
}: {
  /** Worker Lira is available to the company (review L6: the off switch shows either way). */
  available: boolean;
  /** The day the current notice was read, or null. */
  readOn: string | null;
  switchedOff: boolean;
  usedToday: number;
  usedMonth: number;
}) {
  const [read, setRead] = useState(readOn);
  const [off, setOff] = useState(switchedOff);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function choose(input: { kind: "notice_read"; version: string } | { kind: "off" | "on" }) {
    setMessage(null);
    startTransition(async () => {
      const result = await recordWorkerLiraChoiceAction(input).catch(() => null);
      if (!result?.ok) {
        setMessage(result?.message ?? copy.failed);
        return;
      }
      if (input.kind === "notice_read") setRead("today");
      if (input.kind === "off") setOff(true);
      if (input.kind === "on") setOff(false);
      setMessage(copy.saved);
    });
  }

  return (
    <div className="flex flex-col gap-5">
      {!available ? (
        <p
          className="m-0 rounded-xl bg-surface px-4 py-3 text-[15px]"
          data-testid="worker-lira-not-yet"
        >
          {copy.notYet}
        </p>
      ) : null}
      {available ? (
        <section aria-labelledby="lira-notice" className="flex flex-col gap-3">
          <h2 id="lira-notice" className="m-0 type-label text-fg-muted">
            {copy.noticeHeading}
          </h2>
          <WorkerLiraNoticeText />
          {read ? (
            <p className="m-0 text-sm text-fg-muted" data-testid="worker-lira-read">
              {read === "today" ? copy.saved : copy.readOn(read)}
            </p>
          ) : (
            <>
              <p className="m-0 text-sm text-fg-muted">{copy.notRead}</p>
              <Button
                type="button"
                className="h-[52px] rounded-xl text-base"
                disabled={pending}
                data-testid="worker-lira-acknowledge"
                onClick={() => choose({ kind: "notice_read", version: WORKER_LIRA_NOTICE.version })}
              >
                {WORKER_LIRA_NOTICE.acknowledge}
              </Button>
            </>
          )}
        </section>
      ) : null}

      <section
        aria-labelledby="lira-switch"
        className="flex flex-col gap-3 rounded-xl border border-line px-4 py-3"
      >
        <h2
          id="lira-switch"
          className="m-0 text-[15px] font-semibold"
          data-testid="worker-lira-own"
        >
          {off ? copy.isOff : copy.isOn}
        </h2>
        {off && available ? <p className="m-0 text-sm text-fg-muted">{copy.offLine}</p> : null}
        {available ? (
          <p className="m-0 text-sm text-fg-muted tabular-nums">
            {copy.usage(usedToday, usedMonth)}
          </p>
        ) : null}
        {off && !available ? null : (
          <Button
            type="button"
            variant="outline"
            className="h-[52px] rounded-xl text-base"
            disabled={pending}
            data-testid="worker-lira-switch"
            onClick={() => choose({ kind: off ? "on" : "off" })}
          >
            {off ? copy.switchOn : copy.switchOff}
          </Button>
        )}
      </section>

      {message ? (
        <p className="m-0 text-sm" role="status">
          {message}
        </p>
      ) : null}
    </div>
  );
}
