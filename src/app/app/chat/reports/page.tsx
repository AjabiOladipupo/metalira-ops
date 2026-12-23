import type { Metadata } from "next";
import { Suspense } from "react";

import { ChatReports } from "@/components/chat/chat-reports";
import { PageHeader } from "@/components/page-header";
import { getPageSession } from "@/server/identity/session";

import { RouteGate } from "../../_shell/slots";

export const metadata: Metadata = { title: "Chat reports" };

async function Reports() {
  const session = await getPageSession();
  if (!session?.active) return null;
  return (
    <ChatReports
      key={session.active.organisationId}
      me={{ organisationId: session.active.organisationId, userId: session.user.id }}
    />
  );
}

/**
 * Chat messages people reported (slice 14.6), for owners, super admins and HR. It opens with team chat off
 * too. The database leaves out any that is about the person looking.
 */
export default function ChatReportsPage() {
  return (
    <RouteGate href="/app/chat/reports">
      <PageHeader
        title="Chat reports"
        back={{ href: "/app", label: "Home" }}
        description="Messages people reported. Opening one is recorded. Don't tell the person it is about who made it."
      />
      <Suspense fallback={<div aria-hidden className="h-40 rounded-xl bg-surface" />}>
        <Reports />
      </Suspense>
    </RouteGate>
  );
}
