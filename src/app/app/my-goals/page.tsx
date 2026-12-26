import type { Metadata } from "next";

import { MyGoalsView } from "@/app/m/(app)/me/goals/goals-view";
import { PageHeader } from "@/components/page-header";
import { isOwner } from "@/lib/access";
import { MY_GOALS_NAV_ITEM } from "@/lib/nav";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadMyGoals } from "@/server/people/goals-data";

import { RouteGate } from "../_shell/slots";
import { NotLinked } from "../my-time/not-linked";

export const metadata: Metadata = { title: "My goals" };

const PATH = MY_GOALS_NAV_ITEM.href;

/** A linked manager's own goals (slice 5.1a), as the worker app's /m/me/goals shows them. */
async function MyGoalsPage() {
  const active = (await getPageSession())?.active;
  if (!active) return null;
  const header = (
    <PageHeader title={MY_GOALS_NAV_ITEM.label} description={MY_GOALS_NAV_ITEM.description} />
  );
  if (!active.linkedWorkerId) {
    return (
      <>
        {header}
        <NotLinked organisationName={active.organisationName} owner={isOwner(active.access)} />
      </>
    );
  }
  const mine = await loadMyGoals(
    await createServerSupabase(),
    active.organisationId,
    active.linkedWorkerId,
  );
  return (
    <>
      {header}
      {mine ? (
        <div className="w-full max-w-xl">
          <MyGoalsView goals={mine} />
        </div>
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <MyGoalsPage />
      </div>
    </RouteGate>
  );
}
