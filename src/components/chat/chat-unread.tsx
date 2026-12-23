"use client";

import { usePathname } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";

import type { ChatSummary } from "@/lib/chat-types";
import { sumUnread, unreadLabel } from "@/lib/chat-view";

import { chatCall, type ChatMe } from "./chat-client";
import { listenToChat } from "./chat-live";
import { isCrowd, spread } from "./use-chat-signals";

/** The number of unread messages, shared by the menu and the chat screen that reads them. */
let unread = 0;
const listeners = new Set<() => void>();

export function setChatUnread(count: number) {
  if (count === unread) return;
  unread = count;
  for (const listener of listeners) listener();
}

/** Goes up each time chat ends here: a read begun before that says nothing any more. */
let endings = 0;

export function endChatUnread() {
  endings += 1;
  unread = 0;
  for (const listener of listeners) listener();
}

/** The number from the list, for a page that doesn't show the list itself. */
export async function readChatUnread(me: ChatMe): Promise<void> {
  const begun = endings;
  const result = await chatCall<ChatSummary[]>("/app/chat", me, "list", { limit: 100 });
  if (!result.ok || begun !== endings) return;
  crowds = new Set(result.data.filter((c) => isCrowd(c.kind)).map((c) => c.id));
  setChatUnread(sumUnread(result.data));
}
/** The groups the app made, as last read (slice 14.7). */
let crowds = new Set<string>();

export const chatUnreadNow = () => unread;

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function useChatUnread(): number {
  return useSyncExternalStore(subscribe, chatUnreadNow, () => 0);
}

/** Between two reads for the menu's number, however many messages arrive. */
const PAUSE_MS = 3_000;
/** Read again this often whatever comes: a full Realtime plan refuses the channel, and signals have a day's cap. */
const EVERY_MS = 120_000;

/**
 * Keeps the menu's number right on every manager page but the chat itself, which counts what it
 * shows. Draws nothing. Rendered only for someone who can read chats (ChatSlot).
 */
export function ChatUnreadWatch({ organisationId, userId }: ChatMe) {
  const onChat = usePathname().startsWith("/app/chat");
  // Ending chat closes the live channel. When the person stays after all (a change of company that
  // failed), this listens and reads again.
  const ended = useSyncExternalStore(
    subscribe,
    () => endings,
    () => 0,
  );
  useEffect(() => {
    if (onChat) return;
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      timer = undefined;
      last = Date.now();
      await readChatUnread({ organisationId, userId });
    };
    const soon = () => {
      timer ??= setTimeout(() => void read(), Math.max(0, last + PAUSE_MS - Date.now()));
    };
    const crowd = spread(soon);
    let stop = () => {};
    // After the page itself has had its turn.
    const start = setTimeout(() => {
      soon();
      stop = listenToChat(userId, {
        onSignal: (id) => {
          if (id && crowds.has(id)) return crowd.ask();
          crowd.done();
          soon();
        },
      });
    }, 1_500);
    const often = setInterval(() => {
      if (document.visibilityState === "visible") soon();
    }, EVERY_MS);
    return () => {
      clearInterval(often);
      clearTimeout(start);
      clearTimeout(timer);
      crowd.stop();
      stop();
    };
  }, [onChat, ended, organisationId, userId]);
  return null;
}

/** The number itself; nothing at 0, and quiet in a muted chat. The words are for screen readers. */
export function UnreadBadge({
  count,
  muted = false,
  className = "",
}: {
  count: number;
  muted?: boolean;
  className?: string;
}) {
  if (count === 0) return null;
  return (
    <span
      data-testid="chat-unread"
      className={`inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] leading-none font-semibold tabular-nums ${
        muted ? "border border-line text-fg-muted" : "bg-signal text-white dark:text-black"
      } ${className}`}
    >
      {unreadLabel(count)}
      <span className="sr-only"> unread</span>
    </span>
  );
}
