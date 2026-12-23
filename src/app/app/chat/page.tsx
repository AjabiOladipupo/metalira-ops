import { Bell } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { BriefRow } from "@/components/brief/brief-row";
import { ChatApp, ListSkeleton } from "@/components/chat/chat-app";
import { ReportAfterOff } from "@/components/chat/chat-report";
import { ChatClosed } from "@/components/chat/chat-closed";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { LAGOS_TIME_ZONE, todayIn } from "@/lib/dates";
import { CHAT_NAV_ITEM } from "@/lib/nav";
import { alertKey } from "@/server/alerts/keys";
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
  if (!chat?.state.canRead) {
    return (
      <div className="flex flex-col gap-4">
        <ChatClosed state={chat?.state ?? null} />
        {chat?.state.leftGroup ? (
          <ReportAfterOff
            base="/app/chat"
            me={{ organisationId: chat.ctx.organisationId, userId: chat.ctx.userId }}
          />
        ) : null}
      </div>
    );
  }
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
