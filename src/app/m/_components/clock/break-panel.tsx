"use client";

import { liveQuery } from "dexie";
import { useEffect, useState } from "react";

import { useWorkerMessages } from "@/app/m/_components/worker-words";
import { Button } from "@/components/ui/button";
import { queueEvent } from "@/lib/offline/active-queue";
import type { AnyQueueItem } from "@/lib/offline/types";
import type { BreakState } from "@/lib/punches/breaks";

import { useActiveQueue } from "../offline/hooks";
import { useClockState, type ServerLastPunch } from "./use-clock-mode";

/**
 * Slice 3.5: the break buttons while clocked in (clocked breaks), or the question after clocking
 * out (asked breaks). Every answer goes through the offline queue. Breaks still on the phone count
 * over what the server last said.
 */
export function BreakPanel({
  state,
  lastPunch,
}: {
  state: BreakState;
  lastPunch: ServerLastPunch | null;
}) {
  const copy = useWorkerMessages().clock;
  const queue = useActiveQueue();
  const clock = useClockState(lastPunch);
  const [pending, setPending] = useState<{ onBreak: boolean | null; answered: boolean }>({
    onBreak: null,
    answered: false,
  });
  const [busy, setBusy] = useState(false);
  // The clock-in the question is about: the server's, or the one still on this phone.
  const [now] = useState(() => Date.now());

  useEffect(() => {
    if (!queue) return;
    const sub = liveQuery(async () => {
      const rows = (await queue.db.punchQueue.toArray()) as AnyQueueItem[];
      const breaks = rows
        .filter((r) => r.kind === "break" && r.status !== "failed_permanent")
        .sort((a, b) => a.created_at - b.created_at);
      let onBreak: boolean | null = null;
      let answered = false;
      for (const row of breaks) {
        if (row.kind !== "break") continue;
        if (row.payload.action === "answer") answered = true;
        else onBreak = row.payload.action === "start";
      }
      return { onBreak, answered };
    }).subscribe({ next: setPending, error: () => {} });
    return () => sub.unsubscribe();
  }, [queue]);

  if (!queue || !clock.ready) return null;
  const onBreak = pending.onBreak ?? state.on_break;

  async function send(action: "start" | "end" | "answer", took: boolean | null) {
    setBusy(true);
    try {
      await queueEvent({ kind: "break", payload: { action, took } });
    } finally {
      setBusy(false);
    }
  }

  if (state.mode === "record" && clock.clockedIn) {
    return (
      <section aria-label={copy.breakTitle} className="flex flex-col gap-2 px-4 pt-3">
        <p className="m-0 text-[15px]">{onBreak ? copy.onBreak : copy.breakHint}</p>
        <Button
          type="button"
          variant="outline"
          className="h-12"
          disabled={busy}
          onClick={() => send(onBreak ? "end" : "start", null)}
        >
          {onBreak ? copy.breakEnd : copy.breakStart}
        </Button>
      </section>
    );
  }

  // The question: after clocking out of a shift long enough to need a break.
  const startedAt = state.in_at ? Date.parse(state.in_at) : null;
  const longEnough =
    startedAt !== null &&
    (clock.since ?? now) - startedAt >= state.after_minutes * 60_000 &&
    (clock.since ?? now) - startedAt < 24 * 3_600_000;
  if (
    state.mode !== "ask" ||
    clock.clockedIn ||
    state.answered ||
    pending.answered ||
    !longEnough
  ) {
    return pending.answered ? (
      <p role="status" className="m-0 px-4 pt-3 text-sm text-fg-muted">
        {copy.breakSaved}
      </p>
    ) : null;
  }
  return (
    <section
      aria-label={copy.breakTitle}
      className="mx-4 mt-3 flex flex-col gap-2 rounded-lg border border-line p-3"
    >
      <p className="m-0 text-base font-semibold">{copy.breakQuestion(state.minutes)}</p>
      <Button type="button" className="h-12" disabled={busy} onClick={() => send("answer", true)}>
        {copy.breakYes}
      </Button>
      <Button
        type="button"
        variant="outline"
        className="h-12"
        disabled={busy}
        onClick={() => send("answer", false)}
      >
        {copy.breakNo}
      </Button>
    </section>
  );
}
