import type { Metadata } from "next";

import { ConsentScreen } from "@/app/m/_components/consent-screen";
import { PageHeader } from "@/components/page-header";
import { isOwner } from "@/lib/access";
import { formatDate, lagosToday } from "@/lib/dates";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadMyConsents } from "@/server/workforce/consents";

import { RouteGate } from "../../_shell/slots";
import { NotLinked } from "../not-linked";

export const metadata: Metadata = { title: "Location and selfie notices" };

const PATH = "/app/my-time/notices";

/** The Lagos calendar day of a moment, as "14 Nov 2026". */
const day = (at: string | null) => (at ? formatDate(lagosToday(new Date(at))) : null);

/**
 * My time > Location and selfie (slice MC.2; MC.1's Claude default 5 reversed): the linked
 * record's location and selfie notices, as the worker app's Me > Location and selfie shows them,
 * worded as notices read, not consent (security review L4, rule 9): "I have read this" and
 * "Withdraw my reading". Withdrawing stops clock-in from My time until the notice is read again (the database's withdraw_worker_consent, for the caller's own linked record only).
 */
async function NoticesPage() {
  const session = await getPageSession();
  const active = session?.active;
  if (!active) return null;
  const header = (
    <PageHeader
      title="Location and selfie notices"
      description="What My time collects when you clock in, and why."
      back={{ href: "/app/my-time", label: "My time" }}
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
  const consents = await loadMyConsents({
    supabase: await createServerSupabase(),
    workerId: active.linkedWorkerId,
  });
  return (
    <>
      {header}
      <div className="w-full max-w-xl">
        <ConsentScreen
          variant="manager"
          consents={consents.map((c) => ({
            kind: c.kind,
            agreedOn: day(c.acceptedAt),
            withdrawnOn: day(c.withdrawnAt),
          }))}
        />
      </div>
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <NoticesPage />
      </div>
    </RouteGate>
  );
}
