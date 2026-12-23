import { WAITING_FILE_BYTES } from "@/lib/chat-files";
import type { ChatConversation, ChatResult, ChatSummary } from "@/lib/chat-types";
import { CHAT_PAGE, type Outgoing } from "@/lib/chat-view";
import {
  chatsToRead,
  claimChatPhone,
  dropSavedChat,
  dropSavedChats,
  dropUnsent,
  keepSavedChats,
  markStale,
  readSavedChats,
  readUnsent,
  saveChats,
  saveThread,
  saveUnsent,
  stillSaved,
  UNSENT_FOR_MS,
  type SavedCopy,
  type ThreadTags,
  type UnsentRow,
} from "@/lib/offline/chat-store";
import { isStorageLow, storageEstimate } from "@/lib/offline/storage";

import { chatCall, giveAnswer, SIGNED_OUT, type ChatMe } from "./chat-client";
import { besideWords, type ChatOutbox, type OutboxKeeper } from "./chat-outbox";
import { isRefusal, readThread, type ThreadMemory } from "./chat-read";

/** Messages of a chat nobody has opened are read again after this long: one may have been removed. */
const STALE_MS = 12 * 60 * 60_000;

const LOST =
  "The phone needed the room for clocking in, so this file wasn't kept. Delete this, then send it again.";
const TOO_OLD = "It waited 7 days with no network. Send it now, or delete it.";

/** A kept message as the outbox takes it back: one too old, or refused before, waits for the person. */
export function fromLastTime(row: UnsentRow, now: number): Outgoing {
  const old = now - Date.parse(row.at) > UNSENT_FOR_MS;
  const error = row.lost ? LOST : (row.error ?? (old ? TOO_OLD : undefined));
  return {
    key: row.key,
    body: row.body,
    title: row.title,
    afterSeq: row.afterSeq,
    at: row.at,
    kept: true,
    ...(row.file ? { file: row.file } : {}),
    ...(row.lost ? { lost: true } : {}),
    ...besideWords(row),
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
  /** Little room left on the phone: it is for clock-ins, so no chat is saved. */
  private low = false;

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

  /**
   * A small photo or voice note waits with its message (slice 14.4a). A document, a larger one, or any
   * on a phone low on room waits only while the app is open, and the screen says so.
   */
  async put(conversationId: string, message: Outgoing) {
    const { file } = message;
    if (file) {
      const bytes = file.blob.size + (file.small?.size ?? 0);
      if (file.kind === "document" || bytes > WAITING_FILE_BYTES) throw new Error("Not kept.");
      if (isStorageLow(await storageEstimate())) throw new Error("No room.");
    }
    await saveUnsent(this.me, {
      key: message.key,
      conversationId,
      title: message.title ?? "",
      body: message.body,
      ...(file ? { file } : {}),
      ...(message.lost ? { lost: true } : {}),
      ...besideWords(message),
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

  /**
   * The app is looked at again after a while: an old copy goes, and the server is asked whether chat
   * is still open to this person. False when it said no; no answer isn't a no.
   */
  async mayStillRead(): Promise<boolean> {
    await this.claimed;
    if (!(await stillSaved(this.me).catch(() => false))) return true;
    const result = await chatCall(this.base, this.me, "list", { limit: 1 });
    return result.ok || !isRefusal(result.code);
  }

  read(): Promise<SavedCopy | null> {
    return readSavedChats(this.me).catch(() => null);
  }

  /** The list as the server gave it at `answeredAt`, and which chats changed since they were read. */
  async saveList(
    chats: readonly ChatSummary[],
    can: { canSend: boolean; canMakeGroups: boolean },
    answeredAt: number,
    changed: ReadonlySet<string> | "all",
  ): Promise<void> {
    await this.claimed;
    this.low = isStorageLow(await storageEstimate());
    if (this.low) return this.forgetAll();
    await saveChats(this.me, chats, can, answeredAt).catch(() => {});
    await markStale(this.me, changed).catch(() => {});
  }

  saveThread(id: string, thread: ThreadMemory, tags?: ThreadTags) {
    if (this.low) return;
    void saveThread(this.me, id, thread, tags).catch(() => {});
  }

  forget(id: string) {
    void dropSavedChat(this.me, id).catch(() => {});
  }

  /** The whole list as the server drew it. A chat it leaves out goes, before anything else is read. */
  keepOnly(ids: readonly string[]) {
    void keepSavedChats(this.me, ids).catch(() => {});
  }

  /** The server refused a message for a reason that also ends reading. */
  sendRefused(id: string, code: string) {
    if (code === "MLCH4") this.forget(id);
    else if (code === "MLCH1") this.forgetAll();
  }

  forgetAll() {
    void dropSavedChats(this.me).catch(() => {});
  }

  /**
   * Reads the saved chats that are behind, one after the other, so any of them opens with no
   * network. One that hasn't changed costs a few bytes. Never marks one read.
   */
  async catchUp(options: {
    /** Asked before each. Null for the chat on screen, and once the page is hidden or ended. */
    reader: (id: string) => ((thread: ThreadMemory) => void) | null;
    onRefused: (id: string) => void;
  }): Promise<void> {
    const connection = (navigator as { connection?: { saveData?: boolean } }).connection;
    if (connection?.saveData || this.low) return;
    const behind = await chatsToRead(this.me, STALE_MS).catch(() => []);
    for (const { id, thread, tags } of behind) {
      const onThread = options.reader(id);
      if (!onThread) continue;
      // What readThread asks for the whole of a chat.
      const open = { conversationId: id };
      const messages = { conversationId: id, limit: CHAT_PAGE };
      if (thread && tags.open) giveAnswer(this.me, "open", open, tags.open, thread.chat);
      if (thread && tags.messages) {
        giveAnswer(this.me, "messages", messages, tags.messages, thread.messages);
      }
      // The marks of this read's own answers: another read of the chat may finish in between.
      const marks: ThreadTags = {};
      const result = await readThread(
        async <T>(op: "open" | "messages", input: unknown) => {
          const answer = await chatCall<T>(this.base, this.me, op, input);
          marks[op] = answer.tag;
          return answer;
        },
        id,
        () => null,
        { type: "all" },
      );
      if (result.ok) {
        this.saveThread(id, result.data, marks);
        onThread(result.data);
      } else if (result.code === SIGNED_OUT) return this.forgetAll();
      else if (isRefusal(result.code)) options.onRefused(id);
      else return;
    }
  }
}

export const openChatPhone = (base: string, me: ChatMe) => new ChatPhone(base, me);
export type OpenChatPhone = typeof openChatPhone;
