import type { Metadata } from "next";
import { Suspense } from "react";

import { PhoneAlerts } from "@/components/alerts/phone-alerts";
import { workerMessages } from "@/lib/messages/worker";
import { loadAlertsState } from "@/server/alerts/http";
import { alertKey } from "@/server/alerts/keys";
import { workerPageChat } from "@/server/chat/page";
import { requireWorkerPageSession } from "@/server/identity/worker-session";

import { WorkerTopBar } from "../../../_components/worker-top-bar";

export const metadata: Metadata = { title: "Phone alerts" };

async function Alerts() {
  const { organisationId, userId } = await requireWorkerPageSession();
  const key = alertKey();
  const chat = key ? await workerPageChat() : null;
  const alerts = key && chat?.state.canRead ? await loadAlertsState(chat.ctx, key) : null;
  if (!key || !alerts) {
    return (
      <p className="m-0 rounded-xl bg-surface px-4 py-3 text-[15px]">
        Phone alerts aren&apos;t available to you now.
      </p>
    );
  }
  return (
    <PhoneAlerts
      app="m"
      me={{ organisationId, userId }}
      publicKey={key.publicKey}
      initial={alerts}
    />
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
        <p className="m-0 text-[15px] text-fg-muted">
          Know when someone writes to you in Chat while the app is closed.
        </p>
        <Suspense fallback={<span aria-hidden className="block h-64 w-full rounded bg-surface" />}>
          <Alerts />
        </Suspense>
      </div>
    </main>
  );
}
