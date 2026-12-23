import type { ChatConversation, ChatMessage, ChatResult } from "@/lib/chat-types";
import { CHAT_LIMITS } from "@/lib/chat";
import { CHAT_PAGE, gapAfter, mergeMessages, peopleIn } from "@/lib/chat-view";

import { NO_ANSWER } from "./chat-client";

/** A chat as it was last read. */
export interface ThreadMemory {
  chat: ChatConversation;
  messages: ChatMessage[];
  /** The newest message the server has given: one just sent from here may be newer. */
  readTo: number;
  /** When all of it was last read. New messages and names alone don't move it. */
  checkedAt: number;
}

export type ReadCall = <T>(op: "open" | "messages", input: unknown) => Promise<ChatResult<T>>;

/**
 * What to read again: `all` of what is on screen; only the `new` messages, after that many signals;
 * or the `people`, for who has read.
 */
export type ReadWhat = { type: "all" } | { type: "new"; signals: number } | { type: "people" };

/** Pages of older messages read back before the rest is let go. */
const MAX_BACK = 4;

/** True when the answer is "not yours", and not a network or a server that failed. */
export const isRefusal = (code: string) => code !== NO_ANSWER && code !== "failed";

/** One chat read again over what is on screen (`had`). Never throws. */
export async function readThread(
  call: ReadCall,
  id: string,
  had: () => ThreadMemory | null,
  what: ReadWhat,
): Promise<ChatResult<ThreadMemory>> {
  const before = had();
  const checkedAt = Date.now();
  const open = () => call<ChatConversation>("open", { conversationId: id });
  if (before && what.type === "people") {
    const chat = await open();
    return chat.ok ? { ok: true, data: { ...(had() ?? before), chat: chat.data } } : chat;
  }
  if (before && what.type === "new" && before.readTo > 0) {
    // Slice 14.7: in a big group a new message says nothing new of the 1,000 in it. Its people, and whether
    // one may still write, are read with everything else every 2 minutes; a send is refused at once.
    const big = peopleIn(before.chat) > CHAT_LIMITS.groupPeople;
    const [chat, page] = await Promise.all([
      big ? { ok: true as const, data: before.chat } : open(),
      call<ChatMessage[]>("messages", {
        conversationId: id,
        afterSeq: before.readTo,
        limit: CHAT_PAGE,
      }),
    ]);
    if (!chat.ok) return chat;
    if (!page.ok) return page;
    // One signal a message. More signals than messages: one was an edit or a removal, which has no
    // new number, so everything on screen is read again below.
    if (page.data.length === what.signals && page.data.length < CHAT_PAGE) {
      const now = had() ?? before;
      const messages = mergeMessages(now.messages, page.data);
      if (gapAfter(messages) === null) {
        const readTo = page.data.at(-1)?.seq ?? now.readTo;
        return { ok: true, data: { ...now, chat: chat.data, messages, readTo } };
      }
    }
  }
  const [chat, page] = await Promise.all([
    open(),
    call<ChatMessage[]>("messages", { conversationId: id, limit: CHAT_PAGE }),
  ]);
  if (!chat.ok) return chat;
  if (!page.ok) return page;
  let messages = page.data;
  const oldest = had()?.messages[0]?.seq;
  for (let i = 0; i < MAX_BACK; i += 1) {
    const first = messages[0]?.seq;
    if (oldest === undefined || first === undefined || first <= oldest) break;
    const back = await call<ChatMessage[]>("messages", {
      conversationId: id,
      beforeSeq: first,
      limit: CHAT_PAGE,
    });
    if (!back.ok || back.data.length === 0) break;
    messages = [...back.data, ...messages];
  }
  // Older ones than were read again may have been changed or removed since: they are let go, and
  // come again on scrolling up.
  const from = messages[0]?.seq ?? 0;
  const merged = mergeMessages(had()?.messages ?? [], messages).filter((m) => m.seq >= from);
  const gap = gapAfter(merged);
  return {
    ok: true,
    data: {
      chat: chat.data,
      messages: gap === null ? merged : merged.filter((m) => m.seq > gap),
      readTo: page.data.at(-1)?.seq ?? 0,
      checkedAt,
    },
  };
}
