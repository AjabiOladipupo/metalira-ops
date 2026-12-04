import type { Metadata } from "next";

import { workerMessages } from "@/lib/messages/worker";

import { IncidentReport } from "../_components/incident/incident-report";
import { WorkerTopBar } from "../_components/worker-top-bar";

export const metadata: Metadata = {
  title: "Report incident",
  // The page itself holds nothing, but keep it out of search results and link previews.
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/**
 * The worker's incident report screen (slice L2.17).
 *
 * Static and session-free, like the checkpoint page: the form runs on the phone
 * (<IncidentReport>), which asks the server who is signed in and which sites and kinds they may
 * use. The service worker precaches this page and serves it for /m/incident when there is no
 * network, so a guard can report an incident offline; the report waits in the phone's queue.
 */
export default function IncidentPage() {
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m", label: workerMessages.back.home }}>
          <span className="font-display text-xl font-bold">{workerMessages.incident.title}</span>
        </WorkerTopBar>
      </div>
      <IncidentReport />
    </main>
  );
}
