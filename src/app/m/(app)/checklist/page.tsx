import type { Metadata } from "next";
import { Suspense } from "react";

import { lagosToday } from "@/lib/dates";
import { createServerSupabase } from "@/lib/supabase/server";
import { requireWorkerPageSession } from "@/server/identity/worker-session";
import { loadMyChecklist } from "@/server/people/checklists-data";

import { WorkerTopBar } from "../../_components/worker-top-bar";
import { MyChecklistView } from "./my-checklist";

export const metadata: Metadata = { title: "My to-do list" };

async function Tasks() {
  const session = await requireWorkerPageSession();
  const tasks = await loadMyChecklist(await createServerSupabase(), session.organisationId);
  return <MyChecklistView tasks={tasks ?? []} today={lagosToday()} />;
}

/** What the company asks a new starter to do (slice 2.3), from Home. */
export default function MyChecklistPage() {
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m", label: "Home" }} inbox>
          <h1 className="m-0 font-display text-xl font-bold">My to-do list</h1>
        </WorkerTopBar>
      </div>
      <div className="flex flex-col gap-4 px-4 pt-2 pb-4">
        <p className="m-0 text-[15px] text-fg-muted">
          A few things to do as you join. You can work while some are still open.
        </p>
        <Suspense fallback={<span aria-hidden className="h-64 w-full rounded bg-surface" />}>
          <Tasks />
        </Suspense>
      </div>
    </main>
  );
}
