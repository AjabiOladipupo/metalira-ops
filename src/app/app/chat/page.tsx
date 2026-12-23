import type { Metadata } from "next";
import { Suspense } from "react";

import { BriefRow } from "@/components/brief/brief-row";
import { ChatApp, ListSkeleton } from "@/components/chat/chat-app";
import { ChatClosed } from "@/components/chat/chat-closed";
import { PageHeader } from "@/components/page-header";
import { LAGOS_TIME_ZONE, todayIn } from "@/lib/dates";
import { CHAT_NAV_ITEM } from "@/lib/nav";
import { managerPageBrief } from "@/server/brief/page";
import { firstChats, managerPageChat } from "@/server/chat/page";

import { RouteGate } from "../_shell/slots";

export const metadata: Metadata = { title: "Chat" };

/** Lira's line (slice ML.1). The chats never wait for it. */
async function Brief() {
  const mine = await managerPageBrief();
  return mine?.state.state === "on" ? <BriefRow state={mine.state} href="/app/brief" /> : null;
}

async function Chats() {
  const chat = await managerPageChat();
  if (!chat?.state.canRead) return <ChatClosed state={chat?.state ?? null} />;
  const { organisationId, userId } = chat.ctx;
  return (
    <ChatApp
      // Another company, or another person: nothing of the one before stays.
      key={`${organisationId}:${userId}`}
      base="/app/chat"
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
  );
}

/** Team chat for managers (slice 14.1, docs/PHASE_14.md "14.1 screens"). */
export default function ChatPage() {
  return (
    <RouteGate href={CHAT_NAV_ITEM.href}>
      <PageHeader title="Chat" />
      <Suspense fallback={<ListSkeleton />}>
        <Chats />
      </Suspense>
    </RouteGate>
  );
}
