import { Bell } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { BriefRow } from "@/components/brief/brief-row";
import { ListSkeleton } from "@/components/chat/chat-app";
import { ReportAfterOff } from "@/components/chat/chat-report";
import { ChatClosed } from "@/components/chat/chat-closed";
import { LAGOS_TIME_ZONE, todayIn } from "@/lib/dates";
import { workerMessages } from "@/lib/messages/worker";
import { alertKey } from "@/server/alerts/keys";
import { workerPageBrief } from "@/server/brief/page";
import { firstChats, workerPageChat } from "@/server/chat/page";
import { requireWorkerPageSession } from "@/server/identity/worker-session";

import { WorkerChat, WorkerChatClosed } from "../../_components/chat/worker-chat";
import { WorkerTopBar } from "../../_components/worker-top-bar";

export const metadata: Metadata = { title: "Chat" };

/** Lira's line (slice ML.1). The chats never wait for it. */
async function Brief() {
  const mine = await workerPageBrief();
  return mine?.state.state === "on" ? <BriefRow state={mine.state} href="/m/brief" /> : null;
}

async function Chats() {
  await requireWorkerPageSession();
  const chat = await workerPageChat();
  if (!chat?.state.canRead) {
    return (
      <div className="flex flex-col gap-4">
        <ChatClosed state={chat?.state ?? null} />
        {chat?.state.leftGroup ? (
          <ReportAfterOff
            base="/m/chat"
            me={{ organisationId: chat.ctx.organisationId, userId: chat.ctx.userId }}
          />
        ) : null}
        {chat ? (
          <WorkerChatClosed organisationId={chat.ctx.organisationId} userId={chat.ctx.userId} />
        ) : null}
      </div>
    );
  }
  const { organisationId, userId } = chat.ctx;
  return (
    <>
      {alertKey() ? (
        // Slice 14.5: the way to phone alerts, where people think of them.
        <Link
          href="/m/me/alerts"
          data-testid="chat-alerts-link"
          className="-mt-2 mb-1 flex min-h-11 items-center gap-2 text-sm font-medium text-foreground underline underline-offset-4"
        >
          <Bell strokeWidth={1.75} className="size-4 shrink-0" aria-hidden />
          Phone alerts
        </Link>
      ) : null}
      <WorkerChat
        key={`${organisationId}:${userId}`}
        me={{ organisationId, userId }}
        state={chat.state}
        initial={await firstChats(chat)}
        today={todayIn(LAGOS_TIME_ZONE)}
        pinned={
          <Suspense fallback={null}>
            <Brief />
          </Suspense>
        }
      />
    </>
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
