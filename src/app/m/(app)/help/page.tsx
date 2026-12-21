import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { findHelpPages } from "@/lib/help/pages";
import { workerMessages } from "@/lib/messages/worker";
import { isWorkerLiraTopic, workerLiraMessages as copy } from "@/lib/messages/worker-lira";
import { requireWorkerPageSession } from "@/server/identity/worker-session";
import { loadWorkerLiraStatus } from "@/server/lira/worker/status";

import { WorkerLiraAsk } from "../../_components/lira/worker-lira-ask";
import { WorkerTopBar } from "../../_components/worker-top-bar";

export const metadata: Metadata = { title: "Help" };

/** The worker guides (slice 11.4): short pages that read the same with Lira on or off. */
function WorkerGuides() {
  const guides = findHelpPages("worker");
  return (
    <section aria-label="Guides" className="flex flex-col gap-2" data-testid="worker-guides">
      <h2 className="m-0 font-display text-base font-bold">Guides</h2>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {guides
          .slice()
          .sort((a, b) => a.order - b.order)
          .map((g) => (
            <li key={g.slug}>
              <Link
                href={`/m/help/guide/${g.slug}`}
                className="flex min-h-14 flex-col justify-center rounded-xl border border-line px-4 py-2.5 text-foreground no-underline"
              >
                <span className="font-semibold">{g.title}</span>
                <span className="text-[13px] text-fg-muted">{g.summary}</span>
              </Link>
            </li>
          ))}
      </ul>
    </section>
  );
}

async function HelpBody({ searchParams }: { searchParams: PageProps<"/m/help">["searchParams"] }) {
  const status = await loadWorkerLiraStatus().catch(() => null);
  if (!status) return <HelpWithoutLira />;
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
        <WorkerGuides />
      </div>
    </main>
  );
}

/** Signed out or not a worker goes where every worker screen sends them. Renders nothing. */
async function SessionGate() {
  await requireWorkerPageSession();
  return null;
}

/** Worker Lira isn't available here: the guides and the plain sentence the screen always had. */
function HelpWithoutLira() {
  return (
    <main className="flex flex-1 flex-col">
      <Suspense fallback={null}>
        <SessionGate />
      </Suspense>
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m", label: workerMessages.back.home }} inbox>
          <h1 className="m-0 font-display text-xl font-bold">
            {workerMessages.soon.help.title}
          </h1>
        </WorkerTopBar>
      </div>
      <div className="flex flex-col gap-4 px-4 pt-2 pb-4">
        <WorkerGuides />
        <p className="m-0 rounded-xl bg-surface px-4 py-3 text-[15px]">
          {workerMessages.soon.help.body}
        </p>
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
