import { Bell } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { ChatApp, ListSkeleton } from "@/components/chat/chat-app";
import { ChatClosed } from "@/components/chat/chat-closed";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { LAGOS_TIME_ZONE, todayIn } from "@/lib/dates";
import { CHAT_NAV_ITEM } from "@/lib/nav";
import { alertKey } from "@/server/alerts/keys";
import { firstChats, managerPageChat } from "@/server/chat/page";

import { RouteGate } from "../_shell/slots";

export const metadata: Metadata = { title: "Chat" };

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
    />
  );
}

/** Slice 14.5: the way to phone alerts, where people think of them. */
async function AlertsLink() {
  if (!alertKey() || !(await managerPageChat())?.state.canRead) return null;
  return (
    <Button asChild variant="outline" className="h-11">
      <Link href="/app/settings/account#phone-alerts" data-testid="chat-alerts-link">
        <Bell strokeWidth={1.75} aria-hidden />
        Phone alerts
      </Link>
    </Button>
  );
}

/** Team chat for managers (slice 14.1, docs/PHASE_14.md "14.1 screens"). */
export default function ChatPage() {
  return (
    <RouteGate href={CHAT_NAV_ITEM.href}>
      <PageHeader
        title="Chat"
        actions={
          <Suspense fallback={null}>
            <AlertsLink />
          </Suspense>
        }
      />
      <Suspense fallback={<ListSkeleton />}>
        <Chats />
      </Suspense>
    </RouteGate>
  );
}
