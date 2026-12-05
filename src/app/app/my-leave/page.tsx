import type { Metadata } from "next";

import { MyLeaveView } from "@/app/m/(app)/leave/leave-view";
import { PageHeader } from "@/components/page-header";
import { isOwner } from "@/lib/access";
import { LAGOS_TIME_ZONE, todayIn } from "@/lib/dates";
import { MY_LEAVE_NAV_ITEM } from "@/lib/nav";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadMyLeave } from "@/server/people/leave-data";

import { RouteGate } from "../_shell/slots";
import { NotLinked } from "../my-time/not-linked";

export const metadata: Metadata = { title: "My leave" };

const PATH = MY_LEAVE_NAV_ITEM.href;

/**
 * My leave (slice MC.2): a linked manager's own leave, as the worker app's /m/leave shows it: days
 * left, requests waiting (Cancel request), Ask for leave and past requests. Step 1 goes to their
 * record's line manager; they never decide their own (MLLQ6), and approved leave is HR's to cancel.
 */
async function MyLeavePage() {
  const session = await getPageSession();
  const active = session?.active;
  if (!active) return null;
  const header = (
    <PageHeader title={MY_LEAVE_NAV_ITEM.label} description={MY_LEAVE_NAV_ITEM.description} />
  );
  if (!active.linkedWorkerId) {
    return (
      <>
        {header}
        <NotLinked organisationName={active.organisationName} owner={isOwner(active.access)} />
      </>
    );
  }
  const supabase = await createServerSupabase();
  const { data: org } = await supabase
    .from("organisations")
    .select("timezone")
    .eq("id", active.organisationId)
    .maybeSingle();
  const today = todayIn(org?.timezone ?? LAGOS_TIME_ZONE);
  const leave = await loadMyLeave(supabase, active.organisationId, active.linkedWorkerId, today);
  return (
    <>
      {header}
      <div className="w-full max-w-xl">
        <MyLeaveView leave={leave} today={today} variant="manager" />
      </div>
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <MyLeavePage />
      </div>
    </RouteGate>
  );
}
