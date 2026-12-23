import type { ChatMention, ChatSummary } from "@/lib/chat-types";

import { chatCall, forgetAnswers, type ChatMe } from "./chat-client";
import { ChatFileStore, chatFileStore } from "./chat-file-store";
import { endLiveChat } from "./chat-live";
import { ChatOutbox } from "./chat-outbox";
import type { ChatPhone, OpenChatPhone } from "./chat-phone";
import type { ThreadMemory } from "./chat-read";
import { forgetSeenBriefs } from "@/components/brief/brief-seen";
import { sendCall } from "./chat-send-file";
import { endChatUnread } from "./chat-unread";

/** What goes with the words in a box: the number of the message they answer, and whom they name. */
export interface DraftBeside {
  replyTo: number | null;
  chosen: readonly ChatMention[];
  everyone: boolean;
}
export const NOTHING_BESIDE: DraftBeside = { replyTo: null, chosen: [], everyone: false };

/**
 * All the open app holds of one person's chat in one company, in one place so that signing out or
 * changing company ends all of it (slice 14.1).
 */
export class ChatSession {
  /** Chats as they were last read, so one opens again at once. */
  readonly memory = new Map<string, ThreadMemory>();
  /** What is written in each chat's box and not sent. */
  readonly drafts = new Map<string, string>();
  /** The message being answered there, and the people chosen by name (slice 14.4b). */
  readonly besides = new Map<string, DraftBeside>();
  /** Photos and voice notes looked at, in this page's memory only (slice 14.4a). */
  readonly files: ChatFileStore;
  /** When it ended, or null while it is theirs. */
  endedAt: number | null = null;
  private listeners = new Set<() => void>();

  constructor(
    readonly who: string,
    readonly outbox: ChatOutbox,
    /** What the worker's phone keeps (slice 14.2); null in the manager app. */
    readonly phone: ChatPhone | null = null,
    files?: ChatFileStore,
  ) {
    this.files = files ?? new ChatFileStore(async () => null);
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** How often each chat was let go here, and all of them. */
  private gone = new Map<string, number>();
  private allGone = 0;

  /**
   * Taken when a read of a chat begins. When it isn't the same at the end, the chat was let go
   * meanwhile, or the session ended, and what was read isn't kept.
   */
  mark(id: string): string {
    return this.endedAt === null ? `${this.allGone}.${this.gone.get(id) ?? 0}` : "ended";
  }

  /** Every chat is closed to this person: nothing of any of them stays. */
  forgetAll() {
    this.clear();
    this.phone?.forgetAll();
  }

  /** One chat is no longer theirs to read. */
  forget(id: string) {
    this.gone.set(id, (this.gone.get(id) ?? 0) + 1);
    this.memory.delete(id);
    this.drafts.delete(id);
    this.besides.delete(id);
    this.files.clear();
    forgetAnswers();
    this.phone?.forget(id);
  }

  private clear() {
    this.allGone += 1;
    this.memory.clear();
    this.drafts.clear();
    this.besides.clear();
    this.files.clear();
    forgetAnswers();
  }

  /** The whole list was read: a chat that isn't in it is no longer theirs. */
  keepOnly(chats: readonly ChatSummary[]) {
    const theirs = new Set(chats.map((c) => c.id));
    for (const id of new Set([
      ...this.memory.keys(),
      ...this.drafts.keys(),
      ...this.besides.keys(),
    ])) {
      if (!theirs.has(id)) this.forget(id);
    }
  }

  end() {
    this.outbox.close();
    // The phone's own copy is the sign-out's to delete: a session can also end for another page.
    this.clear();
    this.endedAt = Date.now();
    for (const listener of this.listeners) listener();
  }
}

let current: ChatSession | null = null;
let watching = false;

/** This person's, in this company. Someone else's is ended first, its messages unsent. */
export function chatSession(base: string, me: ChatMe, openPhone?: OpenChatPhone): ChatSession {
  const who = `${me.organisationId}:${me.userId}`;
  if (current?.who === who) return current;
  current?.end();
  const phone = openPhone?.(base, me) ?? null;
  const send = sendCall(base, me);
  const outbox = new ChatOutbox(
    async (input) => {
      const result = await send(input);
      // Taken out of the chat: its saved copy goes now, not when the list is next read.
      if (!result.ok) phone?.sendRefused(input.conversationId, result.code);
      return result;
    },
    () => navigator.onLine,
    phone,
    // Whatever comes of it: a file nobody sends is deleted after a day anyway.
    (fileId) => void chatCall(base, me, "file-cancel", { fileId }),
  );
  current = new ChatSession(who, outbox, phone, chatFileStore(base, me));
  void phone?.start(outbox);
  if (!watching) {
    watching = true;
    window.addEventListener("online", () => current?.outbox.wake());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") current?.outbox.wake();
    });
    // The browser's own "Leave site?" while a message would be lost.
    window.addEventListener("beforeunload", (event) => {
      if (current && current.outbox.atRisk > 0) event.preventDefault();
    });
  }
  return current;
}

/** Messages that signing out would lose. */
export function unsentChatMessages(): number {
  return current?.outbox.size ?? 0;
}

/**
 * Before a sign-out or a change of company: nothing more is sent, the live channel closes, and the
 * chats, the words in the boxes and the unread number go from the page.
 */
export function endChat() {
  endLiveChat();
  current?.end();
  current = null;
  endChatUnread();
  forgetSeenBriefs(); // ML.1
}

/** Asks first when that would lose a message. True to go on. */
export function mayEndChat(): boolean {
  const count = unsentChatMessages();
  return (
    count === 0 ||
    window.confirm(
      count === 1
        ? "1 chat message hasn't been sent. Go on and lose it?"
        : `${count} chat messages haven't been sent. Go on and lose them?`,
    )
  );
}
