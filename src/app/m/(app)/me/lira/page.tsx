import type { Metadata } from "next";
import { Suspense } from "react";

import { formatDate, lagosToday } from "@/lib/dates";
import { workerMessages } from "@/lib/messages/worker";
import { workerLiraMessages } from "@/lib/messages/worker-lira";
import { loadWorkerLiraStatus } from "@/server/lira/worker/status";

import { WorkerTopBar } from "../../../_components/worker-top-bar";
import { WorkerLiraSettings } from "../../../_components/lira/worker-lira-settings";

export const metadata: Metadata = { title: "Lira" };

const day = (at: string | null) => (at ? formatDate(lagosToday(new Date(at))) : null);

async function LiraChoices() {
  const status = await loadWorkerLiraStatus().catch(() => null);
  if (!status) {
    return (
      <p
        className="m-0 rounded-xl bg-surface px-4 py-3 text-[15px]"
        data-testid="worker-lira-unavailable"
      >
        {workerLiraMessages.notAvailable}
      </p>
    );
  }
  return (
    <WorkerLiraSettings
      readOn={status.entry === "notice" ? null : day(status.state.noticeReadAt)}
      switchedOff={status.state.switchedOff}
      usedToday={status.state.usedToday}
      usedMonth={status.state.usedMonth}
    />
  );
}

/**
 * Me -> Lira (slice 9.6): the worker Lira notice, the date the worker read it, and their own
 * switch. Shown only while worker Lira is available to the company (the shipping gate, the owner's
 * switch and the plan); otherwise it says so.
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
