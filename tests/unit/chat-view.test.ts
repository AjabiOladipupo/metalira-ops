import { describe, expect, it } from "vitest";

import type { ChatMember, ChatMessage, ChatSummary } from "@/lib/chat-types";
import {
  canStillEdit,
  chatInitials,
  chatListTime,
  chatPreview,
  gapAfter,
  mergeChats,
  mergeMessages,
  retryDelayMs,
  peopleIn,
  sentLine,
  sumUnread,
  stillGoing,
  timeline,
  unreadLabel,
  waitingForReaders,
  type Outgoing,
} from "@/lib/chat-view";

/** Slice 14.1: how the chat screens put messages together. */

const message = (seq: number, change: Partial<ChatMessage> = {}): ChatMessage => ({
  id: `m${seq}`,
  seq,
  senderId: "a",
  senderName: "Ada Obi",
  mine: false,
  body: `words ${seq}`,
  createdAt: "2026-12-22T10:00:00Z",
  editedAt: null,
  removedAt: null,
  ...change,
});
const outgoing = (key: string, body: string, change: Partial<Outgoing> = {}): Outgoing => ({
  key,
  body,
  state: "sending",
  afterSeq: 5,
  at: "2026-12-22T10:00:00Z",
  ...change,
});
const person = (userId: string, readSeq: number, active = true): ChatMember => ({
  userId,
  name: userId,
  jobTitle: null,
  isManager: false,
  active,
  readSeq,
});

describe("messages read again", () => {
  it("keeps each once, in order, and the same list when nothing changed", () => {
    const now = [message(1), message(2)];
    expect(mergeMessages(now, [message(3), message(2)]).map((m) => m.seq)).toEqual([1, 2, 3]);
    expect(mergeMessages(now, [message(2)])).toBe(now);
  });

  it("shows an edit and a removal, and a late answer never brings the words back", () => {
    const edited = message(1, { body: "new", editedAt: "2026-12-22T10:05:00Z" });
    expect(mergeMessages([message(1)], [edited])[0]?.body).toBe("new");
    expect(mergeMessages([edited], [message(1)])[0]?.body).toBe("new");
    const gone = message(1, { body: null, removedAt: "2026-12-22T10:06:00Z" });
    expect(mergeMessages([edited], [gone])[0]?.body).toBeNull();
    expect(mergeMessages([gone], [edited])[0]?.body).toBeNull();
  });

  it("finds the newest gap in the numbers", () => {
    expect(gapAfter([message(1), message(2), message(3)])).toBeNull();
    expect(gapAfter([message(1), message(2), message(7), message(8)])).toBe(2);
    expect(gapAfter([])).toBeNull();
  });
});

describe("a message on its way", () => {
  it("steps aside once it is saved, one for one", () => {
    const saved = message(6, { mine: true, body: "ok" });
    const two = [outgoing("k1", "ok"), outgoing("k2", "ok")];
    expect(stillGoing(two, [saved]).map((o) => o.key)).toEqual(["k2"]);
  });

  it("isn't mistaken for an older one, someone else's, or hidden once it failed", () => {
    const own = message(5, { mine: true, body: "ok" });
    const theirs = message(6, { body: "ok" });
    expect(stillGoing([outgoing("k", "ok")], [own, theirs])).toHaveLength(1);
    const later = message(6, { mine: true, body: "ok" });
    expect(stillGoing([outgoing("k", "ok", { state: "failed" })], [later])).toHaveLength(1);
  });

  it("waits longer between tries, up to 30 seconds", () => {
    expect([1, 2, 3, 4, 5, 9].map(retryDelayMs)).toEqual([2000, 4000, 8000, 16000, 30000, 30000]);
  });
});

describe("the timeline", () => {
  it("starts a day at midnight in Lagos, and a run at each change of person", () => {
    const items = timeline(
      [
        message(1, { createdAt: "2026-12-21T22:30:00Z" }),
        message(2, { createdAt: "2026-12-21T22:40:00Z" }),
        // 23:10 UTC is 00:10 the next day in Lagos.
        message(3, { createdAt: "2026-12-21T23:10:00Z" }),
        message(4, { createdAt: "2026-12-22T09:00:00Z", senderId: "b" }),
      ],
      "2026-12-22",
    );
    expect(items.map((i) => (i.type === "day" ? i.label : [i.message.seq, i.first]))).toEqual([
      "Yesterday",
      [1, true],
      [2, false],
      "Today",
      [3, true],
      [4, true],
    ]);
  });

  it("gives the list the clock today, then the day", () => {
    expect(chatListTime("2026-12-22T09:05:00Z", "2026-12-22")).toBe("10:05");
    expect(chatListTime("2026-12-21T09:05:00Z", "2026-12-22")).toBe("Yesterday");
    expect(chatListTime("2026-12-01T09:05:00Z", "2026-12-22")).toBe("1 Dec 2026");
  });
});

describe("who has read", () => {
  const people = [person("me", 9), person("b", 9), person("c", 4), person("d", 2, false)];
  it("says Sent, Read, or how many", () => {
    expect(sentLine("direct", [person("me", 9), person("b", 8)], "me", 9)).toBe("Sent");
    expect(sentLine("direct", [person("me", 9), person("b", 9)], "me", 9)).toBe("Read");
    expect(sentLine("group", people, "me", 9)).toBe("Read by 1 of 3");
  });
  it("asks again only while someone who still uses chat hasn't read", () => {
    expect(waitingForReaders(people, "me", 9)).toBe(true);
    expect(waitingForReaders(people, "me", 4)).toBe(false);
  });
});

describe("the list", () => {
  const chat = (id: string, activeAt: string, change: Partial<ChatSummary> = {}): ChatSummary => ({
    id,
    kind: "direct",
    title: "Ada Obi",
    otherUserId: "a",
    activeAt,
    lastSeq: 1,
    unread: 0,
    last: null,
    ...change,
  });

  it("drops a chat the person left, and keeps older ones the page doesn't reach", () => {
    const now = [chat("x", "2026-12-22T10:00:00Z"), chat("left", "2026-12-22T09:00:00Z")];
    const old = chat("old", "2026-12-01T09:00:00Z");
    const page = [chat("new", "2026-12-22T11:00:00Z"), chat("x", "2026-12-22T08:00:00Z")];
    expect(mergeChats([...now, old], page, false).map((c) => c.id)).toEqual(["new", "x", "old"]);
    expect(mergeChats([...now, old], page, true).map((c) => c.id)).toEqual(["new", "x"]);
    expect(mergeChats(now, [], true)).toEqual([]);
  });

  it("previews the last message, and who wrote it in a group", () => {
    const last = { senderId: "a", senderName: "Ada", body: "See\n\nyou", removed: false };
    expect(chatPreview(chat("x", ""), "me")).toBe("No messages yet");
    expect(chatPreview(chat("x", "", { last }), "me")).toBe("See you");
    expect(chatPreview(chat("x", "", { last }), "a")).toBe("You: See you");
    expect(chatPreview(chat("x", "", { last, kind: "group" }), "me")).toBe("Ada: See you");
    const gone = { ...last, body: null, removed: true };
    expect(chatPreview(chat("x", "", { last: gone }), "me")).toBe("Message removed");
  });

  it("caps the number and makes initials", () => {
    expect([unreadLabel(3), unreadLabel(99), unreadLabel(100)]).toEqual(["3", "99", "99+"]);
    expect(["Musa Ibrahim", "bola", " Ọlá  de  Alabi ", ""].map(chatInitials)).toEqual([
      "MI",
      "BO",
      "ỌA",
      "",
    ]);
  });
});

it("offers Edit for 15 minutes, on one's own message only", () => {
  const at = Date.parse("2026-12-22T10:00:00Z");
  const mine = message(1, { mine: true });
  expect(canStillEdit(mine, at + 14 * 60_000, 15)).toBe(true);
  expect(canStillEdit(mine, at + 15 * 60_000, 15)).toBe(false);
  expect(canStillEdit(message(1), at, 15)).toBe(false);
  expect(canStillEdit({ ...mine, removedAt: "x" }, at, 15)).toBe(false);
});

describe("groups the app makes (slice 14.3)", () => {
  const person = (userId: string, readSeq: number) =>
    ({ userId, readSeq, active: true, name: userId }) as ChatMember;

  it("a chat nobody has written in shows no time", () => {
    expect(chatListTime("2000-01-01T00:00:00Z", "2026-12-23")).toBe("");
  });

  it("a muted chat doesn't count as unread", () => {
    const chat = (unread: number, muted?: boolean) => ({ unread, muted }) as ChatSummary;
    expect(sumUnread([chat(3), chat(40, true), chat(2, false)])).toBe(5);
  });

  it("says nothing of who has read when only some of the people are listed", () => {
    const people = [person("me", 9), person("boss", 9)];
    expect(sentLine("department", people, "me", 9, 340)).toBe("Sent");
    expect(waitingForReaders(people, "me", 10, 340)).toBe(false);
    expect(sentLine("department", people, "me", 9, 2)).toBe("Read by 1 of 1");
    expect(peopleIn({ people, peopleCount: 340 })).toBe(340);
    // A copy an older version of the app kept on the phone.
    expect(peopleIn({ people })).toBe(2);
  });
});
