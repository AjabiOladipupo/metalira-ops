"use client";

import { useEffect, useState } from "react";

import { ChatApp } from "@/components/chat/chat-app";
import type { ChatMe } from "@/components/chat/chat-client";
import { openChatPhone } from "@/components/chat/chat-phone";
import { chatSession } from "@/components/chat/chat-session";
import { UnsentMessages } from "@/components/chat/chat-unsent";
import type { ChatState, ChatSummary } from "@/lib/chat-types";
import type { SavedCopy } from "@/lib/offline/chat-store";

/**
 * Slice 14.2: team chat in the worker app, with the phone's own store (chat-phone.ts). The manager
 * app never loads any of it.
 */
export function WorkerChat(props: {
  me: ChatMe;
  state: ChatState;
  initial: ChatSummary[] | null;
  today: string;
  saved?: SavedCopy;
  pinned?: React.ReactNode; // ML.1
}) {
  return <ChatApp {...props} base="/m/chat" openPhone={openChatPhone} />;
}

/**
 * On every signed-in worker screen: says whose phone this is now, so anyone else's saved chats go,
 * and sends what was still waiting when the app was closed. `canRead` is the server's answer for
 * chat, or null when it couldn't be read, which isn't a no. An app left open is asked about again
 * each time it is looked at. Draws nothing.
 */
export function ChatPhoneOwner({
  organisationId,
  userId,
  canRead,
}: ChatMe & { canRead: boolean | null }) {
  useEffect(() => {
    const own = chatSession("/m/chat", { organisationId, userId }, openChatPhone);
    if (canRead === false) own.forgetAll();
    const onView = async () => {
      if (document.visibilityState !== "visible" || own.endedAt !== null) return;
      if ((await own.phone?.mayStillRead()) === false) own.forgetAll();
    };
    document.addEventListener("visibilitychange", onView);
    return () => document.removeEventListener("visibilitychange", onView);
  }, [organisationId, userId, canRead]);
  return null;
}

/** Chat is closed to this person: their saved chats go, and what never went is shown to them. */
export function WorkerChatClosed({ organisationId, userId }: ChatMe) {
  const [session, setSession] = useState<ReturnType<typeof chatSession> | null>(null);
  useEffect(() => {
    const own = chatSession("/m/chat", { organisationId, userId }, openChatPhone);
    own.forgetAll();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the browser's own, once
    setSession(own);
  }, [organisationId, userId]);
  return session ? <UnsentMessages outbox={session.outbox} /> : null;
}
