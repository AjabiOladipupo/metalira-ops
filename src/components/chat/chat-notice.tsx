"use client";

import { useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { CHAT_NOTICE_VERSION } from "@/lib/chat";
import { SHOW_READ_MARKS } from "@/lib/chat-view";

/**
 * What a person reads before their first use of team chat (docs/PHASE_14.md, 14.1 and 14.6). A notice,
 * never consent, and a draft for the lawyer. The database records the reading (`chat_read_notice`);
 * the device remembers it too, for a page with no network. `CHAT_NOTICE_VERSION` goes up when the
 * words change in meaning, and everyone reads it once more.
 */
const KEY = "metalira.chat-notice";

const listeners = new Set<() => void>();
/** For a browser that refuses storage: read for as long as the page is open. */
const readHere = new Set<string>();
const mark = (userId: string) => `${CHAT_NOTICE_VERSION}:${userId}`;

function hasRead(userId: string): boolean {
  if (readHere.has(userId)) return true;
  try {
    return (localStorage.getItem(KEY) ?? "").split(" ").includes(mark(userId));
  } catch {
    return false;
  }
}

export function rememberChatNotice(userId: string) {
  readHere.add(userId);
  try {
    // A shared phone has several people: the last few are kept.
    const before = (localStorage.getItem(KEY) ?? "").split(" ").filter(Boolean);
    localStorage.setItem(KEY, [...before.slice(-9), mark(userId)].join(" "));
  } catch {
    // Shown again next time.
  }
  for (const listener of listeners) listener();
}

/** True or false on the device; null while the server draws the page. */
export function useChatNoticeRead(userId: string): boolean | null {
  return useSyncExternalStore<boolean | null>(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => hasRead(userId),
    () => null,
  );
}

const POINTS = [
  "It is for work. Everyone in a chat can read what you send in it.",
  // Owner, 22 Dec 2026: people see who has read a message, and are told so here.
  ...(SHOW_READ_MARKS
    ? ["When you read a message, the people in that chat can see that you have read it."]
    : []),
  "Owners, super admins and HR can't open a chat they aren't in. They read a message only when someone who could read it reports it.",
  "Some groups fill themselves from your team, place of work, department or project. Everyone in one sees your name.",
  "Phone alerts are off until you turn them on. They say who wrote, never the words. A manager can mark a message urgent, and it can ring outside your hours.",
  "If you report a message, owners, super admins and HR see its words and file, what it said before any change, and your name. You choose whether to add the messages around it, with their files, which can be other people's. The person it is about isn't told. If the message is removed, they see that your company removed it.",
  "If you are taken out of a group, or chat is turned off, you can report someone who wrote there for 7 days. You choose whether to add what others wrote.",
  "Messages are encrypted on their way and where they are stored, but not end to end: Metalira Ops stores them and could read them.",
  "You can edit a message for 15 minutes and remove it at any time. The words before are kept with it, and are read only in a report.",
  "Messages are deleted after 12 months. A report is deleted 12 months after it is closed. If your company closes its account or is on hold, they can be kept longer.",
  "You can send photos, documents and voice notes. A voice note is a recording of your voice. Everyone in the chat can play, open and save what you send, and a copy they saved stays with them.",
  "Photos are sent without where they were taken. Nobody turns a voice note into text, and files aren't scanned for viruses.",
  "When you remove a message, nobody can open its file any more. It is kept for 7 days in case it is reported, then deleted. A reported file is kept as long as its report; files added with it from the messages around it go sooner.",
  "Don't send a BVN, NIN, bank account number, PIN or password.",
];

/** The worker app only, where chats are kept to read with no network (slice 14.2). */
const ON_PHONE = [
  "Your recent chats are kept on this phone for up to 3 days, so you can read them with no network. Signing out deletes them. Sign out if you share the phone.",
  "A message you write with no network waits on this phone for 7 days, with a small photo or voice note if it has one. If someone else signs in on the phone, it is deleted after those 7 days.",
];

export function ChatNotice({ onRead, onPhone = false }: { onRead: () => void; onPhone?: boolean }) {
  return (
    <section
      aria-labelledby="chat-notice"
      data-testid="chat-notice"
      className="flex max-w-xl flex-col gap-4 rounded-xl border border-line p-5"
      data-no-fx
    >
      <h2 id="chat-notice" className="m-0 type-h3">
        Before you start
      </h2>
      <ul className="m-0 flex list-none flex-col gap-3 p-0 text-[15px]">
        {[...POINTS, ...(onPhone ? ON_PHONE : [])].map((point) => (
          <li key={point} className="flex gap-3">
            <span aria-hidden className="mt-2 size-1.5 shrink-0 rounded-full bg-foreground" />
            {point}
          </li>
        ))}
      </ul>
      <Button className="h-12 w-full text-base sm:w-fit sm:px-6" onClick={onRead}>
        I have read this
      </Button>
    </section>
  );
}
