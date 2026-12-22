import type { Metadata } from "next";
import { Suspense } from "react";

import { workerMessages } from "@/lib/messages/worker";
import { createServerSupabase } from "@/lib/supabase/server";
import { requireWorkerPageSession } from "@/server/identity/worker-session";
import { lookupWorkerAttendance } from "@/server/workforce/my-attendance";
import { loadMyHours } from "@/server/workforce/timesheet-review-data";

import { WorkerTopBar } from "../../_components/worker-top-bar";
import { WorkerLiraEntry } from "../../_components/lira/worker-lira-entry";
import { MyHoursView } from "./hours-view";

export const metadata: Metadata = { title: "My hours" };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

async function Hours({ searchParams }: { searchParams: PageProps<"/m/hours">["searchParams"] }) {
  const query = await searchParams;
  const raw = typeof query.period === "string" ? query.period : undefined;
  const period = raw && ISO_DATE.test(raw) ? raw : undefined;
  const session = await requireWorkerPageSession();
  if (!session.shiftsEnabled) {
    return (
      <p className="m-0 rounded-xl bg-surface px-4 py-3 text-[15px]" data-testid="hours-off">
        {workerMessages.shiftsOff}
      </p>
    );
  }
  // Slice 12.9.
  if (!(await lookupWorkerAttendance()).hours) {
    return (
      <p className="m-0 rounded-xl bg-surface px-4 py-3 text-[15px]" data-testid="hours-off">
        {workerMessages.attendanceOff}
      </p>
    );
  }
  const supabase = await createServerSupabase();
  const hours = await loadMyHours(supabase, session.organisationId, period);
  return <MyHoursView hours={hours} basePath="/m/hours" />;
}

/**
 * The worker's days this pay period (slice 4.3): minutes, status and "This is wrong", which
 * sends the day back to the approver with the worker's reason.
 */
export default function HoursPage({
  searchParams,
}: {
  searchParams: PageProps<"/m/hours">["searchParams"];
}) {
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m", label: workerMessages.back.home }} inbox>
          <h1 className="m-0 font-display text-xl font-bold">My hours</h1>
        </WorkerTopBar>
      </div>
      <div className="px-4 pt-2 empty:hidden">
        <Suspense fallback={null}>
          <WorkerLiraEntry topic="hours" />
        </Suspense>
      </div>
      <div className="px-4 pt-2 pb-4">
        <Suspense fallback={<span aria-hidden className="block h-64 w-full rounded bg-surface" />}>
          <Hours searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}
