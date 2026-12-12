import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { workerMessages } from "@/lib/messages/worker";
import { isWorkerLiraTopic, workerLiraMessages as copy } from "@/lib/messages/worker-lira";
import { loadWorkerLiraStatus } from "@/server/lira/worker/status";

import { WorkerLiraAsk } from "../../_components/lira/worker-lira-ask";
import { SoonPage } from "../../_components/soon-page";
import { WorkerTopBar } from "../../_components/worker-top-bar";

export const metadata: Metadata = { title: "Help" };

async function HelpBody({ searchParams }: { searchParams: PageProps<"/m/help">["searchParams"] }) {
  const status = await loadWorkerLiraStatus().catch(() => null);
  if (!status) return <SoonPage which="help" />;
  const query = await searchParams;
  const topic = isWorkerLiraTopic(query.topic) ? query.topic : "help";
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m", label: workerMessages.back.home }} inbox>
          <h1 className="m-0 font-display text-xl font-bold">{copy.askTitle}</h1>
        </WorkerTopBar>
      </div>
      <div className="flex flex-col gap-4 px-4 pt-2 pb-4">
        <p className="m-0 text-sm text-fg-muted">{copy.askDescription}</p>
        {status.entry === "off" ? (
          <Gate text={copy.switchedOff} />
        ) : status.entry === "notice" ? (
          <Gate text={copy.readFirst} />
        ) : !status.connected ? (
          <p className="m-0 rounded-xl bg-surface px-4 py-3 text-[15px]">{copy.notConnected}</p>
        ) : (
          <WorkerLiraAsk topic={topic} />
        )}
      </div>
    </main>
  );
}

function Gate({ text }: { text: string }) {
  return (
    <div
      className="flex flex-col gap-3 rounded-xl bg-surface px-4 py-4"
      data-testid="worker-lira-gate"
    >
      <p className="m-0 text-[15px]">{text}</p>
      <Link
        href="/m/me/lira"
        className="inline-flex min-h-[52px] items-center justify-center rounded-lg border border-line text-base font-medium"
      >
        {copy.readFirstLink}
      </Link>
    </div>
  );
}

/**
 * Help (slice 9.7): the worker Lira Ask box while worker Lira is available to this worker;
 * otherwise the screen as before. `?topic=pay|leave|hours|shifts` (the entries on those screens)
 * picks the example questions.
 */
export default function HelpPage({
  searchParams,
}: {
  searchParams: PageProps<"/m/help">["searchParams"];
}) {
  return (
    <Suspense fallback={<span aria-hidden className="block h-96 w-full rounded bg-surface" />}>
      <HelpBody searchParams={searchParams} />
    </Suspense>
  );
}
