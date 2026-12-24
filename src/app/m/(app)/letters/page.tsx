import type { Metadata } from "next";
import { Suspense } from "react";

import { MyLettersView } from "@/components/letters/my-letters";
import { lagosToday } from "@/lib/dates";
import { workerMessages } from "@/lib/messages/worker";
import { createServerSupabase } from "@/lib/supabase/server";
import { requireWorkerPageSession } from "@/server/identity/worker-session";
import { loadMyLetters } from "@/server/people/letters-data";

import { WorkerTopBar } from "../../_components/worker-top-bar";

export const metadata: Metadata = { title: "My letters" };

async function Letters() {
  const session = await requireWorkerPageSession();
  const letters = await loadMyLetters(await createServerSupabase(), session.organisationId);
  if (!letters) {
    return (
      <p className="m-0 text-[15px]">Your company doesn&apos;t send letters in the app now.</p>
    );
  }
  return <MyLettersView letters={letters} base="/m/letters" today={lagosToday()} />;
}

/** My letters (slice 2.2a): contracts to sign, policies to read, and those already answered. */
export default function MyLettersPage() {
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m/me", label: workerMessages.back.me }} inbox>
          <h1 className="m-0 font-display text-xl font-bold">My letters</h1>
        </WorkerTopBar>
      </div>
      <div className="flex flex-col gap-5 px-4 pt-2 pb-4">
        <Suspense fallback={<span aria-hidden className="h-64 w-full rounded bg-surface" />}>
          <Letters />
        </Suspense>
      </div>
    </main>
  );
}
