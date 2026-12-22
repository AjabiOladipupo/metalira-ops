"use client";

import { usePathname } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";

import type { ChatSummary } from "@/lib/chat-types";
import { unreadLabel } from "@/lib/chat-view";

import { chatCall, type ChatMe } from "./chat-client";
import { listenToChat } from "./chat-live";

/** The number of unread messages, shared by the menu and the chat screen that reads them. */
let unread = 0;
const listeners = new Set<() => void>();

export function setChatUnread(count: number) {
  if (count === unread) return;
  unread = count;
  for (const listener of listeners) listener();
}

export const sumUnread = (chats: readonly ChatSummary[]) =>
  chats.reduce((sum, chat) => sum + chat.unread, 0);

export function useChatUnread(): number {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => unread,
    () => 0,
  );
}

/** Between two reads for the menu's number, however many messages arrive. */
const PAUSE_MS = 3_000;

/**
 * Keeps the menu's number right on every manager page but the chat itself, which counts what it
 * shows. Draws nothing. Rendered only for someone who can read chats (ChatSlot).
 */
export function ChatUnreadWatch({ organisationId, userId }: ChatMe) {
  const onChat = usePathname().startsWith("/app/chat");
  useEffect(() => {
    if (onChat) return;
    let stopped = false;
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      timer = undefined;
      last = Date.now();
      const result = await chatCall<ChatSummary[]>(
        "/app/chat",
        { organisationId, userId },
        "list",
        { limit: 100 },
      );
      if (stopped) return;
      if (result.ok) setChatUnread(sumUnread(result.data));
    };
    const soon = () => {
      timer ??= setTimeout(() => void read(), Math.max(0, last + PAUSE_MS - Date.now()));
    };
    let stop = () => {};
    // After the page itself has had its turn.
    const start = setTimeout(() => {
      soon();
      stop = listenToChat(userId, { onSignal: soon });
    }, 1_500);
    return () => {
      stopped = true;
      clearTimeout(start);
      clearTimeout(timer);
      stop();
    };
  }, [onChat, organisationId, userId]);
  return null;
}

/** The number itself; nothing at 0. The words are for screen readers. */
export function UnreadBadge({ count, className = "" }: { count: number; className?: string }) {
  if (count === 0) return null;
  return (
    <span
      data-testid="chat-unread"
      className={`inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-signal px-1.5 text-[11px] leading-none font-semibold text-white tabular-nums dark:text-black ${className}`}
    >
      {unreadLabel(count)}
      <span className="sr-only"> unread</span>
    </span>
  );
}
