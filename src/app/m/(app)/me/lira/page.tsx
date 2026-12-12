import type { Metadata } from "next";
import { Suspense } from "react";

import { formatDate, lagosToday } from "@/lib/dates";
import { workerMessages } from "@/lib/messages/worker";
import { WORKER_LIRA_NOTICE, workerLiraMessages } from "@/lib/messages/worker-lira";
import { loadWorkerLiraOwnState } from "@/server/lira/worker/status";

import { WorkerTopBar } from "../../../_components/worker-top-bar";
import { WorkerLiraSettings } from "../../../_components/lira/worker-lira-settings";

export const metadata: Metadata = { title: "Lira" };

const day = (at: string | null) => (at ? formatDate(lagosToday(new Date(at))) : null);

async function LiraChoices() {
  const own = await loadWorkerLiraOwnState().catch(() => null);
  if (!own) {
    return (
      <p
        className="m-0 rounded-xl bg-surface px-4 py-3 text-[15px]"
        data-testid="worker-lira-unavailable"
      >
        {workerLiraMessages.notAvailable}
      </p>
    );
  }
  const current = own.noticeVersion === WORKER_LIRA_NOTICE.version;
  return (
    <WorkerLiraSettings
      available={own.availableHere}
      readOn={current ? day(own.noticeReadAt) : null}
      switchedOff={own.switchedOff}
      usedToday={own.usedToday}
      usedMonth={own.usedMonth}
    />
  );
}

/**
 * Me -> Lira (slice 9.6): the worker Lira notice, the date the worker read it, and their own
 * switch. Review L6: the worker can always switch it off for themselves, even before worker Lira is
 * available to the company; the notice and switching on wait until it is.
 */
export default function WorkerLiraPage() {
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m/me", label: workerMessages.back.me }} inbox>
          <h1 className="m-0 font-display text-xl font-bold">{workerLiraMessages.title}</h1>
        </WorkerTopBar>
      </div>
      <div className="px-4 pt-2 pb-4">
        <Suspense fallback={<span aria-hidden className="block h-96 w-full rounded bg-surface" />}>
          <LiraChoices />
        </Suspense>
      </div>
    </main>
  );
}
