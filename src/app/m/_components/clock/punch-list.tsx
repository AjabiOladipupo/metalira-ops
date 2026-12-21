"use client";

import { liveQuery } from "dexie";
import { Check, Smartphone, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";

import { lagosToday } from "@/lib/dates";
import { workerMessages } from "@/lib/messages/worker";
import { UNSENT_STATUSES } from "@/lib/offline/types";
import { punchListRows, type PunchListRow, type PunchState } from "@/lib/punches/punch-list";
import { isPunchQueueKind } from "@/lib/punches/clock";
import { formatShortDay, timeIn } from "@/lib/roster";

import { useActiveQueue } from "../offline/hooks";
import type { ServerLastPunch } from "./use-clock-mode";

const copy = workerMessages.clock;
const LAGOS = "Africa/Lagos";

const STATE_TEXT: Record<PunchState, string> = {
  saved: copy.stateSaved,
  sent: copy.stateSent,
  refused: copy.stateRefused,
};

const STATE_ICON: Record<PunchState, typeof Check> = {
  saved: Smartphone,
  sent: Check,
  refused: TriangleAlert,
};

/** "05:56" for today, "Mon 14 Dec 05:56" for another day, in Lagos. */
function when(ms: number): string {
  const iso = new Date(ms).toISOString();
  const time = timeIn(iso, LAGOS);
  const day = lagosToday(new Date(ms));
  return day === lagosToday() ? time : `${formatShortDay(day)} ${time}`;
}

/**
 * The punches on the Clock screen and where each one is (slice 11.3): "Saved on phone" while it
 * waits for network, "Sent" once the company has it, "Not accepted" if the server refused it. The
 * state is always written out, never only an icon. Punches on the phone come from the phone's
 * queue; the phone deletes a punch once it is sent, so "Sent" is the server's last punch. The
 * offline banner stays as it was.
 */
export function PunchList({ lastPunch }: { lastPunch: ServerLastPunch | null }) {
  const queue = useActiveQueue();
  const [onPhone, setOnPhone] = useState<Parameters<typeof punchListRows>[0]>([]);
  useEffect(() => {
    if (!queue) return;
    const subscription = liveQuery(async () => {
      const rows = await queue.db.punchQueue.where("status").anyOf(UNSENT_STATUSES).toArray();
      return rows.flatMap((row) =>
        isPunchQueueKind(row.kind)
          ? [
              {
                id: row.client_event_id,
                kind: row.kind === "clock_in" ? ("in" as const) : ("out" as const),
                at: row.device_time,
                status: row.status,
              },
            ]
          : [],
      );
    }).subscribe({
      next: (value) => setOnPhone(value),
      error: () => setOnPhone([]),
    });
    return () => {
      subscription.unsubscribe();
      setOnPhone([]);
    };
  }, [queue]);

  const rows = punchListRows(queue ? onPhone : [], lastPunch);
  return (
    <section aria-labelledby="punch-list-title" className="flex flex-col gap-2 px-4 pt-1 pb-4">
      <h2 id="punch-list-title" className="m-0 text-sm font-semibold text-fg-muted">
        {copy.punchListTitle}
      </h2>
      {rows.length === 0 ? (
        <p className="m-0 text-[15px] text-fg-muted" data-testid="punch-list-empty">
          {copy.punchListEmpty}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="punch-list">
          {rows.map((row) => (
            <PunchRow key={row.key} row={row} />
          ))}
        </ul>
      )}
    </section>
  );
}

function PunchRow({ row }: { row: PunchListRow }) {
  const Icon = STATE_ICON[row.state];
  return (
    <li
      className="flex min-h-11 items-center justify-between gap-3 rounded-lg border border-line px-3 py-2 text-[15px]"
      data-testid="punch-row"
      data-state={row.state}
    >
      <span className="min-w-0">
        {row.kind === "in" ? copy.punchIn : copy.punchOut}
        <span className="text-fg-muted"> · {when(row.at)}</span>
      </span>
      <span className="inline-flex shrink-0 items-center gap-1.5 font-medium">
        <Icon strokeWidth={1.75} className="size-4" aria-hidden />
        {STATE_TEXT[row.state]}
      </span>
    </li>
  );
}
