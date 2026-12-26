import type { Metadata } from "next";

import { MyTrainingView } from "@/app/m/(app)/me/training/training-view";
import { PageHeader } from "@/components/page-header";
import { isOwner } from "@/lib/access";
import { MY_TRAINING_NAV_ITEM } from "@/lib/nav";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadMyTraining } from "@/server/people/training-data";

import { RouteGate } from "../_shell/slots";
import { NotLinked } from "../my-time/not-linked";

export const metadata: Metadata = { title: "My training" };

const PATH = MY_TRAINING_NAV_ITEM.href;

/** A linked manager's own courses (slice 5.2), as the worker app's /m/me/training shows them. */
async function MyTrainingPage() {
  const active = (await getPageSession())?.active;
  if (!active) return null;
  const header = (
    <PageHeader title={MY_TRAINING_NAV_ITEM.label} description={MY_TRAINING_NAV_ITEM.description} />
  );
  if (!active.linkedWorkerId) {
    return (
      <>
        {header}
        <NotLinked organisationName={active.organisationName} owner={isOwner(active.access)} />
      </>
    );
  }
  const mine = await loadMyTraining(
    await createServerSupabase(),
    active.organisationId,
    active.linkedWorkerId,
  );
  return (
    <>
      {header}
      {mine ? (
        <div className="w-full max-w-xl">
          <MyTrainingView courses={mine} />
        </div>
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <MyTrainingPage />
      </div>
    </RouteGate>
  );
}
