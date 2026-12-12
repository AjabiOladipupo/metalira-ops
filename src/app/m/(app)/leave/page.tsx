import type { Metadata } from "next";
import { Suspense } from "react";

import { LAGOS_TIME_ZONE, todayIn } from "@/lib/dates";
import { workerMessages } from "@/lib/messages/worker";
import { createServerSupabase } from "@/lib/supabase/server";
import { requireWorkerPageSession } from "@/server/identity/worker-session";
import { loadMyLeave } from "@/server/people/leave-data";

import { WorkerTopBar } from "../../_components/worker-top-bar";
import { WorkerLiraEntry } from "../../_components/lira/worker-lira-entry";
import { MyLeaveView } from "./leave-view";

export const metadata: Metadata = { title: "Leave" };

async function Body() {
  const session = await requireWorkerPageSession();
  const supabase = await createServerSupabase();
  const { data: org } = await supabase
    .from("organisations")
    .select("timezone")
    .eq("id", session.organisationId)
    .maybeSingle();
  const today = todayIn(org?.timezone ?? LAGOS_TIME_ZONE);
  const leave = await loadMyLeave(supabase, session.organisationId, session.workerId, today);

  return <MyLeaveView leave={leave} today={today} />;
}

/** The worker's leave (slice 4.4, WkLeave board): balances, ask for leave, past requests. */
export default function LeavePage() {
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m", label: workerMessages.back.home }} inbox>
          <span className="font-display text-xl font-bold">Leave</span>
        </WorkerTopBar>
      </div>
      <div className="px-4 pt-2 empty:hidden">
        <Suspense fallback={null}>
          <WorkerLiraEntry topic="leave" />
        </Suspense>
      </div>
      <div className="px-4 pt-2 pb-4">
        <Suspense fallback={<span aria-hidden className="block h-96 w-full rounded bg-surface" />}>
          <Body />
        </Suspense>
      </div>
    </main>
  );
}
