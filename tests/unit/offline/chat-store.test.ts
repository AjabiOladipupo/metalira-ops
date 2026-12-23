/**
 * Slice 14.2: what the worker's phone keeps of team chat, for whom and for how long (Dexie on
 * fake-indexeddb).
 */
import "fake-indexeddb/auto";

import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fromLastTime } from "@/components/chat/chat-phone";
import type { ChatConversation, ChatMessage, ChatSummary } from "@/lib/chat-types";
import {
  chatPhoneOwner,
  chatsToRead,
  claimChatPhone,
  deleteChatPhone,
  dropChatCopies,
  dropEverySavedChat,
  dropSavedChats,
  dropWaitingFiles,
  markStale,
  readSavedChats,
  readUnsent,
  saveChats,
  saveThread,
  saveUnsent,
  stillSaved,
  type UnsentRow,
} from "@/lib/offline/chat-store";

const ORG = "0b6f8a8e-2c4e-4d4f-9a39-0d6a2f2b8a01";
const PETER = { organisationId: ORG, userId: "6f1c3a52-9b0e-4c7e-8d0a-4d8f7c6b5a01" };
const AMINA = { organisationId: ORG, userId: "6f1c3a52-9b0e-4c7e-8d0a-4d8f7c6b5a02" };
const CAN = { canSend: true, canMakeGroups: false };
const NOW = Date.parse("2026-12-22T10:00:00Z");
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

const chat = (id: string, lastSeq = 1) => ({ id, lastSeq, title: `Chat ${id}` }) as ChatSummary;
const thread = (count: number, checkedAt = NOW) => ({
  checkedAt,
  chat: { id: "c", lastSeq: count } as ChatConversation,
  messages: Array.from(
    { length: count },
    (_, i) => ({ id: `m${i + 1}`, seq: i + 1 }) as ChatMessage,
  ),
});
const unsent = (key: string, at = NOW, change: Partial<UnsentRow> = {}): UnsentRow => ({
  key,
  conversationId: "c",
  title: "Night team",
  body: `words ${key}`,
  afterSeq: 0,
  at: new Date(at).toISOString(),
  ...change,
});
const databases = async () => (await Dexie.getDatabaseNames()).filter((n) => /chat/.test(n));

beforeEach(async () => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });
  await claimChatPhone(PETER, NOW);
});
afterEach(async () => {
  for (const owner of [PETER, AMINA]) await deleteChatPhone(owner);
  vi.unstubAllGlobals();
});

describe("the copy to read with no network", () => {
  it("keeps 20 chats and the last 50 messages of each", async () => {
    await saveChats(
      PETER,
      Array.from({ length: 30 }, (_, i) => chat(`c${i}`)),
      CAN,
      NOW,
    );
    await saveThread(PETER, "c0", thread(80));
    await saveThread(PETER, "c25", thread(3));
    const copy = (await readSavedChats(PETER, NOW))!;
    expect(copy.chats.map((c) => c.id)).toEqual(Array.from({ length: 20 }, (_, i) => `c${i}`));
    expect([...copy.threads.keys()]).toEqual(["c0"]);
    expect(copy.threads.get("c0")!.messages).toHaveLength(50);
    expect(copy.threads.get("c0")!.messages[0]!.seq).toBe(31);
  });

  it("reads for 3 days after the last check, then is deleted", async () => {
    await saveChats(PETER, [chat("c")], CAN, NOW);
    expect(await readSavedChats(PETER, NOW + 3 * DAY - HOUR)).not.toBeNull();
    expect(await readSavedChats(PETER, NOW + 3 * DAY + HOUR)).toBeNull();
    // Deleted, not hidden: putting the clock back doesn't bring it back.
    expect(await readSavedChats(PETER, NOW)).toBeNull();
    // And the next answer from the server starts a new one.
    await saveChats(PETER, [chat("c")], CAN, NOW + 4 * DAY);
    expect(await readSavedChats(PETER, NOW + 4 * DAY)).not.toBeNull();
  });

  it("a chat's messages go 3 days after they were read, however new the list is", async () => {
    await saveChats(PETER, [chat("quiet"), chat("busy")], CAN, NOW);
    await saveThread(PETER, "quiet", thread(2));
    await saveThread(PETER, "busy", thread(2));
    // The list is read every day; "quiet" isn't, and a message in it may have been removed.
    await saveChats(PETER, [chat("quiet"), chat("busy")], CAN, NOW + 4 * DAY);
    await saveThread(PETER, "busy", thread(2, NOW + 4 * DAY));
    const copy = (await readSavedChats(PETER, NOW + 4 * DAY))!;
    expect([...copy.threads.keys()]).toEqual(["busy"]);
    // Deleted, not hidden.
    expect([...(await readSavedChats(PETER, NOW + 4 * DAY))!.threads.keys()]).toEqual(["busy"]);
    expect((await chatsToRead(PETER, 12 * HOUR, NOW + 4 * DAY)).map((c) => c.id)).toEqual([
      "quiet",
    ]);
  });

  it("any page of the app deletes a copy past its time, chat opened or not", async () => {
    await saveChats(PETER, [chat("c")], CAN, NOW);
    await claimChatPhone(PETER, NOW + 4 * DAY);
    // Looked at with the clock back inside the 3 days: gone, not hidden.
    expect(await readSavedChats(PETER, NOW + DAY)).toBeNull();
  });

  it("a clock put back ends it too", async () => {
    await saveChats(PETER, [chat("c")], CAN, NOW);
    expect(await readSavedChats(PETER, NOW + 2 * DAY)).not.toBeNull();
    expect(await readSavedChats(PETER, NOW + DAY)).toBeNull();
  });

  it("a chat no longer in the list goes with its messages", async () => {
    await saveChats(PETER, [chat("a"), chat("b")], CAN, NOW);
    await saveThread(PETER, "b", thread(2));
    await saveChats(PETER, [chat("a")], CAN, NOW);
    await saveChats(PETER, [chat("a"), chat("b")], CAN, NOW);
    expect((await readSavedChats(PETER, NOW))!.threads.size).toBe(0);
  });

  it("says which chats are behind: never read, newer, changed, or read long ago", async () => {
    await saveChats(
      PETER,
      ["new", "same", "more", "changed", "old"].map((id) => chat(id)),
      CAN,
      NOW,
    );
    for (const id of ["same", "more", "changed"]) await saveThread(PETER, id, thread(1));
    await saveThread(PETER, "old", thread(1, NOW - DAY));
    await saveChats(
      PETER,
      ["new", "same", "more", "changed", "old"].map((id) => chat(id, id === "more" ? 2 : 1)),
      CAN,
      NOW,
    );
    const behind = async () => (await chatsToRead(PETER, 12 * HOUR, NOW)).map((c) => c.id);
    await markStale(PETER, new Set(["changed"]), NOW + 1);
    expect(await behind()).toEqual(["new", "more", "changed", "old"]);
    // Only a whole read that began after the change settles it.
    await saveThread(PETER, "changed", thread(1));
    expect(await behind()).toContain("changed");
    await saveThread(PETER, "changed", thread(1, NOW + 2));
    expect(await behind()).not.toContain("changed");
    // Signals were missed: any of them may have changed.
    await markStale(PETER, "all", NOW + 3);
    expect(await behind()).toHaveLength(5);
  });
});

describe("one phone, several people", () => {
  it("someone else signing in ends the copy, and keeps the messages not sent", async () => {
    await saveChats(PETER, [chat("c")], CAN, NOW);
    await saveUnsent(PETER, unsent("1"));
    await claimChatPhone(AMINA, NOW);
    expect(chatPhoneOwner()).toEqual(AMINA);
    expect(await readSavedChats(PETER, NOW)).toBeNull();
    expect(await readUnsent(AMINA)).toEqual([]);
    // A page of the first person left open can't write for them any more.
    await saveChats(PETER, [chat("c")], CAN, NOW);
    expect(await readSavedChats(PETER, NOW)).toBeNull();
    await expect(saveUnsent(PETER, unsent("2"))).rejects.toThrow();
    // Theirs again at their next sign-in.
    await claimChatPhone(PETER, NOW + DAY);
    expect((await readUnsent(PETER)).map((r) => r.key)).toEqual(["1"]);
  });

  it("nothing waiting: no database of theirs stays at all", async () => {
    await saveChats(PETER, [chat("c")], CAN, NOW);
    await claimChatPhone(AMINA, NOW);
    expect(await databases()).toEqual([]);
  });

  it("messages nobody came back for go after 7 days", async () => {
    await saveUnsent(PETER, unsent("1"));
    await claimChatPhone(AMINA, NOW + 6 * DAY);
    expect(await databases()).toHaveLength(1);
    await claimChatPhone(AMINA, NOW + 8 * DAY);
    expect(await databases()).toEqual([]);
  });

  it("a session that ended: no copy for anyone, the messages wait", async () => {
    await saveChats(PETER, [chat("c")], CAN, NOW);
    await saveUnsent(PETER, unsent("1"));
    await dropEverySavedChat(NOW);
    expect(chatPhoneOwner()).toBeNull();
    expect(await readSavedChats(PETER, NOW)).toBeNull();
    expect(await readUnsent(PETER)).toHaveLength(1);
  });

  it("a session that ended never deletes one's own old message: only someone else signing in does", async () => {
    // Older than 7 days by the phone's real clock, which the page goes by.
    await saveUnsent(PETER, unsent("old", Date.now() - 8 * DAY));
    await dropEverySavedChat();
    await claimChatPhone(PETER);
    expect((await readUnsent(PETER)).map((r) => r.key)).toEqual(["old"]);
    await dropEverySavedChat();
    await claimChatPhone(AMINA);
    expect(await databases()).toEqual([]);
  });

  it("looked at again: a copy past its time goes, and only its own phone is looked at", async () => {
    await saveChats(PETER, [chat("c")], CAN, NOW);
    expect(await stillSaved(PETER, NOW + DAY)).toBe(true);
    expect(await stillSaved(AMINA, NOW + DAY)).toBe(false);
    expect(await stillSaved(PETER, NOW + 4 * DAY)).toBe(false);
    expect(await readSavedChats(PETER, NOW + DAY)).toBeNull();
  });

  it("a sign-in page that finishes late leaves alone who signed in since", async () => {
    await claimChatPhone(AMINA, NOW + 5);
    await saveChats(AMINA, [chat("c")], CAN, NOW + 5);
    await dropEverySavedChat(NOW);
    expect(chatPhoneOwner()).toEqual(AMINA);
    expect(await readSavedChats(AMINA, NOW + 6)).not.toBeNull();
    await dropEverySavedChat(NOW + 7);
    expect(chatPhoneOwner()).toBeNull();
    expect(await readSavedChats(AMINA, NOW + 7)).toBeNull();
  });

  it("no room for a clock-in: every copy goes, the messages not sent stay", async () => {
    await saveChats(PETER, [chat("c")], CAN, NOW);
    await saveUnsent(PETER, unsent("1"));
    await dropChatCopies();
    expect(await readSavedChats(PETER, NOW)).toBeNull();
    expect(await readUnsent(PETER)).toHaveLength(1);
  });

  it("signing out deletes everything; chat closed to them, only the copy", async () => {
    await saveChats(PETER, [chat("c")], CAN, NOW);
    await saveUnsent(PETER, unsent("1"));
    await dropSavedChats(PETER);
    expect(await readSavedChats(PETER, NOW)).toBeNull();
    expect(await readUnsent(PETER)).toHaveLength(1);
    await deleteChatPhone(PETER);
    expect(await databases()).toEqual([]);
    expect(chatPhoneOwner()).toBeNull();
    await claimChatPhone(PETER, NOW);
    await saveChats(PETER, [chat("c")], CAN, NOW);
    expect(await readSavedChats(PETER, NOW)).not.toBeNull();
  });

  it("another company of the same login is someone else", async () => {
    await saveChats(PETER, [chat("c")], CAN, NOW);
    const other = { ...PETER, organisationId: "0b6f8a8e-2c4e-4d4f-9a39-0d6a2f2b8a02" };
    await claimChatPhone(other, NOW);
    expect(await readSavedChats(PETER, NOW)).toBeNull();
    await deleteChatPhone(other);
  });
});

describe("messages not sent", () => {
  it("come back in the order they were written", async () => {
    await saveUnsent(PETER, unsent("b", NOW + 2));
    await saveUnsent(PETER, unsent("a", NOW + 1));
    expect((await readUnsent(PETER)).map((r) => r.key)).toEqual(["a", "b"]);
  });

  it("after 7 days, or once refused, one waits for the person and doesn't go by itself", () => {
    expect(fromLastTime(unsent("1"), NOW + 6 * DAY)).toMatchObject({
      state: "waiting",
      kept: true,
    });
    expect(fromLastTime(unsent("1"), NOW + 8 * DAY)).toMatchObject({
      state: "failed",
      error: "It waited 7 days with no network. Send it now, or delete it.",
    });
    expect(fromLastTime(unsent("1", NOW, { error: "Not yours." }), NOW)).toMatchObject({
      state: "failed",
      error: "Not yours.",
    });
  });
});

/** Slice 14.4a: a small photo or voice note waits with its message. */
describe("files waiting to be sent", () => {
  const file = (bytes: number) => ({
    kind: "photo" as const,
    ext: "webp",
    name: null,
    blob: new Blob([new Uint8Array(bytes)]),
    width: 4,
    height: 3,
    durationMs: null,
  });
  const MB = 1024 * 1024;

  it("come back with their bytes, and go with everything else on signing out", async () => {
    await claimChatPhone(PETER, NOW);
    await saveUnsent(PETER, unsent("1", NOW, { file: file(10) }));
    const [row] = await readUnsent(PETER);
    expect(row?.file).toMatchObject({ kind: "photo", ext: "webp" });
    expect(fromLastTime(row!, NOW).file).toMatchObject({ kind: "photo" });
    await deleteChatPhone(PETER);
    expect(await databases()).toEqual([]);
  });

  it("take at most 10 MB of the phone, however many there are", async () => {
    await claimChatPhone(PETER, NOW);
    for (let i = 0; i < 9; i += 1) await saveUnsent(PETER, unsent(`${i}`, NOW, { file: file(MB) }));
    await expect(saveUnsent(PETER, unsent("x", NOW, { file: file(2 * MB) }))).rejects.toThrow();
    // Words, and the same one saved again, still go in.
    await saveUnsent(PETER, unsent("y", NOW));
    await saveUnsent(PETER, unsent("0", NOW, { file: file(MB), error: "No." }));
    expect(await readUnsent(PETER)).toHaveLength(10);
  });

  it("give up their room to a clock-in, and say so", async () => {
    await claimChatPhone(PETER, NOW);
    await saveUnsent(PETER, unsent("1", NOW, { file: file(10) }));
    await saveUnsent(PETER, unsent("2", NOW));
    await dropWaitingFiles();
    const [first, second] = await readUnsent(PETER);
    expect(first).toMatchObject({ key: "1", lost: true, body: "words 1" });
    expect(first?.file).toBeUndefined();
    expect(fromLastTime(first!, NOW)).toMatchObject({ state: "failed", lost: true });
    expect(fromLastTime(second!, NOW)).toMatchObject({ state: "waiting" });
  });
});
