import type { Metadata } from "next";
import { Suspense } from "react";

import { workerMessages } from "@/lib/messages/worker";
import { createServerSupabase } from "@/lib/supabase/server";
import { requireWorkerPageSession } from "@/server/identity/worker-session";
import { loadMyGoals } from "@/server/people/goals-data";

import { WorkerTopBar } from "../../../_components/worker-top-bar";
import { MyGoalsView } from "./goals-view";

export const metadata: Metadata = { title: "My goals" };

async function Goals() {
  const session = await requireWorkerPageSession();
  const mine = await loadMyGoals(
    await createServerSupabase(),
    session.organisationId,
    session.workerId,
  );
  if (!mine) {
    return <p className="m-0 text-[15px]">Your company doesn&apos;t keep goals in the app now.</p>;
  }
  return <MyGoalsView goals={mine} />;
}

/** Me > My goals (slice 5.1a): this worker's goals, their progress, and proposing one. */
export default function MyGoalsPage() {
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m/me", label: workerMessages.back.me }} inbox>
          <h1 className="m-0 font-display text-xl font-bold">My goals</h1>
        </WorkerTopBar>
      </div>
      <div className="flex flex-col gap-5 px-4 pt-2 pb-4">
        <Suspense fallback={<span aria-hidden className="h-64 w-full rounded bg-surface" />}>
          <Goals />
        </Suspense>
      </div>
    </main>
  );
}
