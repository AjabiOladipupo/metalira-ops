import type { Metadata } from "next";
import { Suspense } from "react";

import { MyDocumentsView } from "./documents-view";
import { lagosToday } from "@/lib/dates";
import { workerMessages } from "@/lib/messages/worker";
import { createServerSupabase } from "@/lib/supabase/server";
import { requireWorkerPageSession } from "@/server/identity/worker-session";
import { loadMyDocuments } from "@/server/people/staff-documents-data";

import { WorkerTopBar } from "../../../_components/worker-top-bar";

export const metadata: Metadata = { title: "My documents" };

async function Documents() {
  const session = await requireWorkerPageSession();
  const mine = await loadMyDocuments(await createServerSupabase(), session.organisationId);
  if (!mine) {
    return (
      <p className="m-0 text-[15px]">Your company doesn&apos;t keep documents in the app now.</p>
    );
  }
  return <MyDocumentsView mine={mine} today={lagosToday()} />;
}

/** Me > My documents (slice 2.1): the worker's own papers, and sending what the company asks for. */
export default function MyDocumentsPage() {
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m/me", label: workerMessages.back.me }} inbox>
          <h1 className="m-0 font-display text-xl font-bold">My documents</h1>
        </WorkerTopBar>
      </div>
      <div className="flex flex-col gap-5 px-4 pt-2 pb-4">
        <Suspense fallback={<span aria-hidden className="h-64 w-full rounded bg-surface" />}>
          <Documents />
        </Suspense>
      </div>
    </main>
  );
}
