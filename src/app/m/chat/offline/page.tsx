import type { Metadata } from "next";
import { Suspense } from "react";

import { ListSkeleton } from "@/components/chat/chat-app";
import { workerMessages } from "@/lib/messages/worker";

import { SavedChat } from "../../_components/chat/saved-chat";
import { WorkerTopBar } from "../../_components/worker-top-bar";

export const metadata: Metadata = {
  title: "Chat",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/**
 * Team chat with no network (slice 14.2). Static and session-free like the incident page: the
 * service worker precaches it and shows it for /m/chat when that page can't load. What it shows is
 * read on the phone (<SavedChat>).
 */
export default function OfflineChatPage() {
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m", label: workerMessages.back.home }}>
          <h1 className="m-0 font-display text-xl font-bold">Chat</h1>
        </WorkerTopBar>
      </div>
      <div className="flex flex-1 flex-col px-4 pt-2 pb-4">
        <Suspense fallback={<ListSkeleton />}>
          <SavedChat />
        </Suspense>
      </div>
    </main>
  );
}
