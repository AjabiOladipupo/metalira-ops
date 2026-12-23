import type { Metadata } from "next";
import { Suspense } from "react";

import { PhoneAlerts } from "@/components/alerts/phone-alerts";
import { workerMessages } from "@/lib/messages/worker";
import { loadAlertsState } from "@/server/alerts/http";
import { workerPageAlerts } from "@/server/alerts/page";
import { requireWorkerPageSession } from "@/server/identity/worker-session";

import { WorkerTopBar } from "../../../_components/worker-top-bar";

export const metadata: Metadata = { title: "Phone alerts" };

async function Alerts() {
  await requireWorkerPageSession();
  const page = await workerPageAlerts();
  const alerts = page ? await loadAlertsState(page.ctx, page.key) : null;
  if (!page || !alerts) {
    return (
      <p className="m-0 rounded-xl bg-surface px-4 py-3 text-[15px]">
        Phone alerts aren&apos;t available to you now.
      </p>
    );
  }
  const { organisationId, userId } = page.ctx;
  return (
    <>
      <p className="m-0 text-[15px] text-fg-muted">{page.about}</p>
      <PhoneAlerts
        app="m"
        me={{ organisationId, userId }}
        publicKey={page.key.publicKey}
        initial={alerts}
        chat={page.chat}
        brief={page.brief}
      />
    </>
  );
}

/** Me -> Phone alerts (slice 14.5): the worker's own, on this phone. */
export default function WorkerAlertsPage() {
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m/me", label: workerMessages.back.me }} inbox>
          <h1 className="m-0 font-display text-xl font-bold">Phone alerts</h1>
        </WorkerTopBar>
      </div>
      <div className="flex flex-col gap-4 px-4 pt-2 pb-4">
        <Suspense fallback={<span aria-hidden className="block h-64 w-full rounded bg-surface" />}>
          <Alerts />
        </Suspense>
      </div>
    </main>
  );
}
