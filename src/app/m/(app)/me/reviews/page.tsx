import type { Metadata } from "next";
import { Suspense } from "react";

import { workerMessages } from "@/lib/messages/worker";
import { createServerSupabase } from "@/lib/supabase/server";
import { requireWorkerPageSession } from "@/server/identity/worker-session";
import { loadMyReviews } from "@/server/people/reviews-data";

import { WorkerTopBar } from "../../../_components/worker-top-bar";
import { MyReviewsView } from "./reviews-view";

export const metadata: Metadata = { title: "My reviews" };

async function Reviews() {
  const session = await requireWorkerPageSession();
  const mine = await loadMyReviews(
    await createServerSupabase(),
    session.organisationId,
    session.workerId,
  );
  if (!mine) {
    return (
      <p className="m-0 text-[15px]">Your company doesn&apos;t keep reviews in the app now.</p>
    );
  }
  return <MyReviewsView reviews={mine} />;
}

/** Me > My reviews (slice 5.1b): this worker's own reviews. */
export default function MyReviewsPage() {
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m/me", label: workerMessages.back.me }} inbox>
          <h1 className="m-0 font-display text-xl font-bold">My reviews</h1>
        </WorkerTopBar>
      </div>
      <div className="flex flex-col gap-5 px-4 pt-2 pb-4">
        <Suspense fallback={<span aria-hidden className="h-64 w-full rounded bg-surface" />}>
          <Reviews />
        </Suspense>
      </div>
    </main>
  );
}
