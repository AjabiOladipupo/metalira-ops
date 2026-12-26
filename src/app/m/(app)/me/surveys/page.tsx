import type { Metadata } from "next";
import { Suspense } from "react";

import { SurveyAnswerList } from "@/app/app/surveys/answer-list";
import { workerMessages } from "@/lib/messages/worker";
import { createServerSupabase } from "@/lib/supabase/server";
import { getStaffParts } from "@/server/identity/staff-parts";
import { requireWorkerPageSession } from "@/server/identity/worker-session";
import { loadMySurveys } from "@/server/surveys/data";

import { WorkerTopBar } from "../../../_components/worker-top-bar";

export const metadata: Metadata = { title: "Surveys" };

async function Mine() {
  const session = await requireWorkerPageSession();
  if (!(await getStaffParts(session.organisationId)).surveys) {
    return <p className="m-0 text-[15px]">Your company doesn&apos;t run surveys in the app now.</p>;
  }
  const mine = await loadMySurveys(await createServerSupabase(), session.organisationId);
  return <SurveyAnswerList surveys={mine} from="worker" />;
}

/** Me > Surveys (slice 5.5): answering, anonymously. */
export default function SurveysPage() {
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m/me", label: workerMessages.back.me }} inbox>
          <h1 className="m-0 font-display text-xl font-bold">Surveys</h1>
        </WorkerTopBar>
      </div>
      <div className="flex flex-col gap-5 px-4 pt-2 pb-4">
        <Suspense fallback={<span aria-hidden className="h-64 w-full rounded bg-surface" />}>
          <Mine />
        </Suspense>
      </div>
    </main>
  );
}
