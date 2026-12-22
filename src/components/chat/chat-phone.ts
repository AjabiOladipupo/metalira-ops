import type { ChatConversation, ChatResult, ChatSummary } from "@/lib/chat-types";
import type { Outgoing } from "@/lib/chat-view";
import {
  chatsToRead,
  claimChatPhone,
  dropSavedChat,
  dropSavedChats,
  dropUnsent,
  readSavedChats,
  readUnsent,
  saveChats,
  saveThread,
  saveUnsent,
  UNSENT_FOR_MS,
  type SavedCopy,
  type UnsentRow,
} from "@/lib/offline/chat-store";

import { chatCall, SIGNED_OUT, type ChatMe } from "./chat-client";
import type { ChatOutbox, OutboxKeeper } from "./chat-outbox";
import { isRefusal, readThread, type ThreadMemory } from "./chat-read";

/** Messages of a chat nobody has opened are read again after this long: one may have been removed. */
const STALE_MS = 12 * 60 * 60_000;

const TOO_OLD = "It waited 7 days with no network. Send it now, or delete it.";

/** A kept message as the outbox takes it back: one too old, or refused before, waits for the person. */
export function fromLastTime(row: UnsentRow, now: number): Outgoing {
  const old = now - Date.parse(row.at) > UNSENT_FOR_MS;
  const error = row.error ?? (old ? TOO_OLD : undefined);
  return {
    key: row.key,
    body: row.body,
    title: row.title,
    afterSeq: row.afterSeq,
    at: row.at,
    kept: true,
    ...(error === undefined ? { state: "waiting" } : { state: "failed", error }),
  };
}

/**
 * Slice 14.2: one person's chat on their phone, for the worker app: the outbox's keeper, and the
 * copy to read with no network (src/lib/offline/chat-store.ts). A phone that can't keep anything (a
 * private window, no room left) works as before, so every failure here is quiet.
 */
export class ChatPhone implements OutboxKeeper {
  private readonly claimed: Promise<void>;

  constructor(
    private readonly base: string,
    private readonly me: ChatMe,
  ) {
    this.claimed = claimChatPhone(me).catch(() => {});
  }

  /** Takes back what was waiting when the app was closed, and sends it. */
  async start(outbox: ChatOutbox): Promise<void> {
    await this.claimed;
    const rows = await readUnsent(this.me).catch(() => []);
    const now = Date.now();
    outbox.restore(
      rows.map((row) => ({
        conversationId: row.conversationId,
        message: fromLastTime(row, now),
      })),
    );
  }

  async put(conversationId: string, message: Outgoing) {
    await saveUnsent(this.me, {
      key: message.key,
      conversationId,
      title: message.title ?? "",
      body: message.body,
      afterSeq: message.afterSeq,
      at: message.at,
      ...(message.state === "failed" ? { error: message.error ?? "" } : {}),
    });
  }

  drop(key: string) {
    return dropUnsent(this.me, key);
  }

  async mayStillSend(conversationId: string): Promise<ChatResult<unknown>> {
    const result = await chatCall<ChatConversation>(this.base, this.me, "open", { conversationId });
    if (!result.ok && isRefusal(result.code)) {
      if (result.code === SIGNED_OUT) this.forgetAll();
      else this.forget(conversationId);
    }
    return result;
  }

  read(): Promise<SavedCopy | null> {
    return readSavedChats(this.me).catch(() => null);
  }

  async saveList(
    chats: readonly ChatSummary[],
    can: { canSend: boolean; canMakeGroups: boolean },
  ): Promise<void> {
    await this.claimed;
    await saveChats(this.me, chats, can).catch(() => {});
  }

  saveThread(id: string, thread: ThreadMemory) {
    void saveThread(this.me, id, thread).catch(() => {});
  }

  forget(id: string) {
    void dropSavedChat(this.me, id).catch(() => {});
  }

  forgetAll() {
    void dropSavedChats(this.me).catch(() => {});
  }

  /**
   * Reads the saved chats that are behind, one after the other, so any of them opens with no
   * network. `changed` had a signal: an edit or a removal has no new number. Never marks one read.
   */
  async catchUp(options: {
    changed: ReadonlySet<string>;
    /** Asked before each: false for the chat on screen, and once the page is hidden or ended. */
    wanted: (id: string) => boolean;
    onThread: (id: string, thread: ThreadMemory) => void;
    onRefused: (id: string) => void;
  }): Promise<void> {
    const connection = (navigator as { connection?: { saveData?: boolean } }).connection;
    if (connection?.saveData) return;
    const behind = await chatsToRead(this.me, options.changed, STALE_MS).catch(() => []);
    for (const id of behind) {
      if (!options.wanted(id)) continue;
      const result = await readThread(
        (op, input) => chatCall(this.base, this.me, op, input),
        id,
        () => null,
        { type: "all" },
      );
      if (result.ok) {
        this.saveThread(id, result.data);
        options.onThread(id, result.data);
      } else if (result.code === SIGNED_OUT) return this.forgetAll();
      else if (isRefusal(result.code)) options.onRefused(id);
      else return;
    }
  }
}

export const openChatPhone = (base: string, me: ChatMe) => new ChatPhone(base, me);
export type OpenChatPhone = typeof openChatPhone;
