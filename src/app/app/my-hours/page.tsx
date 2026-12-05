import type { Metadata } from "next";

import { MyHoursView } from "@/app/m/(app)/hours/hours-view";
import { PageHeader } from "@/components/page-header";
import { isOwner } from "@/lib/access";
import { MY_HOURS_NAV_ITEM } from "@/lib/nav";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadMyLinkedHours } from "@/server/workforce/my-self-service";

import { RouteGate } from "../_shell/slots";
import { NotLinked } from "../my-time/not-linked";
import { RefreshButton } from "./refresh-button";

export const metadata: Metadata = { title: "My hours" };

const PATH = MY_HOURS_NAV_ITEM.href;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * My hours (slice MC.2): a linked manager's own days in one pay period, as the worker app's
 * /m/hours shows them, with "This is wrong" on a day that can still be sent back. Their days are
 * approved by another manager (MLTA1 refuses their own).
 */
async function MyHoursPage({
  searchParams,
}: {
  searchParams: PageProps<"/app/my-hours">["searchParams"];
}) {
  const [session, query] = await Promise.all([getPageSession(), searchParams]);
  const active = session?.active;
  if (!active) return null;
  const header = (
    <PageHeader
      title={MY_HOURS_NAV_ITEM.label}
      description={MY_HOURS_NAV_ITEM.description}
      actions={active.linkedWorkerId ? <RefreshButton /> : undefined}
    />
  );
  if (!active.linkedWorkerId) {
    return (
      <>
        {header}
        <NotLinked organisationName={active.organisationName} owner={isOwner(active.access)} />
      </>
    );
  }
  const raw = typeof query.period === "string" ? query.period : undefined;
  const period = raw && ISO_DATE.test(raw) ? raw : undefined;
  const hours = await loadMyLinkedHours(
    await createServerSupabase(),
    active.organisationId,
    active.linkedWorkerId,
    period,
  );
  return (
    <>
      {header}
      <MyHoursView hours={hours} basePath={PATH} variant="manager" />
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/app/my-hours">) {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <MyHoursPage searchParams={searchParams} />
      </div>
    </RouteGate>
  );
}
