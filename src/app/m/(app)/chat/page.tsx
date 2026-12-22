import type { Metadata } from "next";
import { Suspense } from "react";

import { ChatApp, ListSkeleton } from "@/components/chat/chat-app";
import { ChatClosed } from "@/components/chat/chat-closed";
import { LAGOS_TIME_ZONE, todayIn } from "@/lib/dates";
import { workerMessages } from "@/lib/messages/worker";
import { firstChats, workerPageChat } from "@/server/chat/page";
import { requireWorkerPageSession } from "@/server/identity/worker-session";

import { WorkerTopBar } from "../../_components/worker-top-bar";

export const metadata: Metadata = { title: "Chat" };

async function Chats() {
  await requireWorkerPageSession();
  const chat = await workerPageChat();
  if (!chat?.state.canRead) return <ChatClosed state={chat?.state ?? null} />;
  const { organisationId, userId } = chat.ctx;
  return (
    <ChatApp
      key={`${organisationId}:${userId}`}
      base="/m/chat"
      me={{ organisationId, userId }}
      state={chat.state}
      initial={await firstChats(chat)}
      today={todayIn(LAGOS_TIME_ZONE)}
    />
  );
}

/** Team chat in the worker app (slice 14.1, docs/PHASE_14.md "14.1 screens"). */
export default function WorkerChatPage() {
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m", label: workerMessages.back.home }} inbox>
          <h1 className="m-0 font-display text-xl font-bold">Chat</h1>
        </WorkerTopBar>
      </div>
      <div className="flex flex-1 flex-col px-4 pt-2 pb-4">
        <Suspense fallback={<ListSkeleton />}>
          <Chats />
        </Suspense>
      </div>
    </main>
  );
}
