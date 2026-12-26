import type { Metadata } from "next";
import { Suspense } from "react";

import { workerMessages } from "@/lib/messages/worker";
import { createServerSupabase } from "@/lib/supabase/server";
import { requireWorkerPageSession } from "@/server/identity/worker-session";
import { loadMyTraining } from "@/server/people/training-data";

import { WorkerTopBar } from "../../../_components/worker-top-bar";
import { MyTrainingView } from "./training-view";

export const metadata: Metadata = { title: "My training" };

async function Training() {
  const session = await requireWorkerPageSession();
  const mine = await loadMyTraining(
    await createServerSupabase(),
    session.organisationId,
    session.workerId,
  );
  if (!mine) {
    return (
      <p className="m-0 text-[15px]">Your company doesn&apos;t keep its courses in the app now.</p>
    );
  }
  return <MyTrainingView courses={mine} />;
}

/** Me > My training (slice 5.2): the courses this worker was given, and saying they finished one. */
export default function MyTrainingPage() {
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m/me", label: workerMessages.back.me }} inbox>
          <h1 className="m-0 font-display text-xl font-bold">My training</h1>
        </WorkerTopBar>
      </div>
      <div className="flex flex-col gap-5 px-4 pt-2 pb-4">
        <Suspense fallback={<span aria-hidden className="h-64 w-full rounded bg-surface" />}>
          <Training />
        </Suspense>
      </div>
    </main>
  );
}
