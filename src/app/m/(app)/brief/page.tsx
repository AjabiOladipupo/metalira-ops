import type { Metadata } from "next";
import { Suspense } from "react";

import { BriefSkeleton, BriefView } from "@/components/brief/brief-view";
import { workerMessages } from "@/lib/messages/worker";
import { workerPageAlerts } from "@/server/alerts/page";
import { markBriefSeenAction, setWorkerBriefAction } from "@/server/brief/actions";
import { workerPageBrief, workerPageBriefText } from "@/server/brief/page";
import { requireWorkerPageSession } from "@/server/identity/worker-session";

import { WorkerTopBar } from "../../_components/worker-top-bar";

export const metadata: Metadata = { title: "Morning brief" };

async function MyBrief() {
  await requireWorkerPageSession();
  const mine = await workerPageBrief();
  const on = mine?.state.state === "on" && !mine.state.stopped;
  return (
    <BriefView
      mine={mine}
      brief={on ? await workerPageBriefText() : null}
      home="/m"
      alertsHref={(await workerPageAlerts()) ? "/m/me/alerts" : null}
      onSwitch={setWorkerBriefAction}
      onSeen={markBriefSeenAction}
    />
  );
}

/** Lira's morning brief on the phone app (slice ML.1). Like every signed-in page, never cached. */
export default function WorkerBriefPage() {
  return (
    <main className="flex flex-1 flex-col gap-3 px-4 pt-3 pb-6">
      <WorkerTopBar back={{ href: "/m", label: workerMessages.back.home }} inbox>
        <h1 className="m-0 font-display text-xl font-bold">Morning brief</h1>
      </WorkerTopBar>
      <Suspense fallback={<BriefSkeleton />}>
        <MyBrief />
      </Suspense>
    </main>
  );
}
