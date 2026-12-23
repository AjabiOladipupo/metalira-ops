import { Suspense } from "react";

import { AlertsOwner } from "@/components/alerts/alerts-owner";
import { WordsProvider } from "@/components/words";
import { createServerSupabase } from "@/lib/supabase/server";
import { workerPageWords } from "@/server/identity/company-words";
import { alertKey } from "@/server/alerts/keys";
import { workerPageChat } from "@/server/chat/page";
import { getPageSession } from "@/server/identity/session";
import { lookupWorkerPageSession } from "@/server/identity/worker-session";
import {
  appNoticeReadingIsCurrent,
  currentAppNotice,
  reportAppNoticeCheckFailure,
} from "@/server/workforce/app-notice";
import { lookupWorkerAttendance } from "@/server/workforce/my-attendance";
import { lookupCrewPageSession } from "@/server/workforce/crew-page-session";

import { AppNoticeScreen } from "../_components/app-notice-screen";
import { BottomNav } from "../_components/bottom-nav";
import { EndChat } from "@/components/chat/end-chat";
import { ChatPhoneOwner } from "../_components/chat/worker-chat";
import { QueueOwnerSync } from "../_components/offline/queue-owner";

/**
 * Opens the signed-in worker's offline queue (slice 3.4) with the ids from the verified
 * session. Renders nothing; signed out or unlinked logins get no queue (the pages redirect).
 */
async function QueueOwner() {
  const lookup = await lookupWorkerPageSession();
  if (lookup.type === "worker") {
    return (
      <QueueOwnerSync
        organisationId={lookup.session.organisationId}
        workerId={lookup.session.workerId}
        userId={lookup.session.userId}
      />
    );
  }
  // A line manager on crew clock-in (slice 3.6): their queue is keyed by their membership.
  if (lookup.type !== "not_worker") return null;
  const crew = await lookupCrewPageSession();
  if (crew.type !== "crew") return null;
  return (
    <QueueOwnerSync
      organisationId={crew.session.organisationId}
      workerId={crew.session.actorId}
      userId={crew.session.userId}
    />
  );
}

/**
 * Whose saved chats this phone may keep (slice 14.2): the signed-in worker's. A login that isn't a
 * linked worker has none; a signed-out one is sent to the sign-in page, which clears them.
 */
async function ChatPhone() {
  const lookup = await lookupWorkerPageSession();
  if (lookup.type === "worker") {
    const { organisationId, userId } = lookup.session;
    const chat = await workerPageChat();
    return (
      <>
        <ChatPhoneOwner
          organisationId={organisationId}
          userId={userId}
          canRead={chat?.state.canRead ?? null}
        />
        <AlertsOwner
          app="m"
          organisationId={organisationId}
          userId={userId}
          publicKey={alertKey()?.publicKey ?? null}
        />
      </>
    );
  }
  if (lookup.type === "signed_out") return null;
  // A manager on crew clock-in keeps the alerts they turned on in the manager app.
  return <EndChat alertsOf={(await getPageSession())?.user.id ?? null} />;
}

/** The bottom nav without Clock when the worker's company has Shifts off (slice 3.0). */
async function WorkerBottomNav() {
  const lookup = await lookupWorkerPageSession();
  // A line manager opening crew clock-in has no worker tabs.
  if (lookup.type === "not_worker") return null;
  // Slice 12.9: nor for someone who doesn't clock in.
  const { clock } = await lookupWorkerAttendance();
  return (
    <BottomNav
      shiftsEnabled={(lookup.type !== "worker" || lookup.session.shiftsEnabled) && clock}
    />
  );
}

/**
 * The worker app notice, once (security review M2, 4 Dec 2026): a worker whose latest recorded
 * acknowledgement is of an older version sees the updated notice instead of the page until they
 * acknowledge it. Anyone else (a crew supervisor, signed out) gets the page, which checks its own
 * session. If the reading can't be checked, the page shows and the notice waits for next time.
 */
async function AppNoticeGate({ children }: { children: React.ReactNode }) {
  const lookup = await lookupWorkerPageSession();
  if (lookup.type !== "worker") return children;
  let current = true;
  try {
    current = await appNoticeReadingIsCurrent(
      await createServerSupabase({ channel: "worker_app" }),
      lookup.session.workerId,
    );
  } catch (error) {
    reportAppNoticeCheckFailure(error);
  }
  return current ? children : <AppNoticeScreen notice={currentAppNotice()} />;
}

/** The company's own words for the page's client components (slice 12.5), inside its boundary. */
async function CompanyWordsGate({ children }: { children: React.ReactNode }) {
  return <WordsProvider words={await workerPageWords()}>{children}</WordsProvider>;
}

/**
 * Signed-in worker screens (slice 1.10): the page above, the bottom nav below. Sign-in and
 * invite links sit outside this group, so they have no nav. Each page checks the worker
 * session itself, inside its own Suspense boundary.
 */
export default function WorkerAppLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <Suspense fallback={null}>
        <QueueOwner />
      </Suspense>
      <Suspense fallback={null}>
        <ChatPhone />
      </Suspense>
      <div className="flex flex-1 flex-col pb-[calc(4rem+env(safe-area-inset-bottom))]">
        <Suspense fallback={null}>
          <CompanyWordsGate>
            <AppNoticeGate>{children}</AppNoticeGate>
          </CompanyWordsGate>
        </Suspense>
      </div>
      <Suspense fallback={<BottomNav />}>
        <WorkerBottomNav />
      </Suspense>
    </>
  );
}
