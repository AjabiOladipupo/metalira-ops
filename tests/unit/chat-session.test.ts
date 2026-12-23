import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({ dropped: 0 }));
vi.mock("next/navigation", () => ({ usePathname: () => "/app" }));
vi.mock("@/lib/supabase/client", () => ({
  createBrowserSupabase: () => ({
    realtime: { setAuth: async () => {} },
    removeChannel: async () => void (hoisted.dropped += 1),
    channel: () => {
      const channel = { on: () => channel, subscribe: () => channel };
      return channel;
    },
  }),
}));

import { readThread, type ThreadMemory } from "@/components/chat/chat-read";
import { listenToChat } from "@/components/chat/chat-live";
import {
  chatSession,
  endChat,
  mayEndChat,
  unsentChatMessages,
} from "@/components/chat/chat-session";
import { chatUnreadNow, readChatUnread, setChatUnread } from "@/components/chat/chat-unread";
import { isCrowd, paced, retries, spread } from "@/components/chat/use-chat-signals";
import type { ChatConversation, ChatMessage, ChatSummary } from "@/lib/chat-types";

/** Slice 14.1's security review: what the open app holds, and when it lets it go. */

const me = { organisationId: "o1", userId: "u1" };
const conversation = { id: "c", people: [] } as unknown as ChatConversation;
const thread = (messages: ChatMessage[] = []): ThreadMemory => ({
  chat: conversation,
  messages,
  readTo: messages.at(-1)?.seq ?? 0,
  checkedAt: 0,
});
const summary = (id: string) => ({ id }) as ChatSummary;
const written = { key: "k", body: "words", afterSeq: 0, at: "2026-12-22T10:00:00Z" };

describe("one person's chat in the open app", () => {
  const confirm = vi.fn<(text: string) => boolean>();
  beforeEach(() => {
    vi.useFakeTimers();
    hoisted.dropped = 0;
    confirm.mockReset().mockReturnValue(false);
    vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {}, confirm });
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener() {},
      removeEventListener() {},
    });
    vi.stubGlobal("navigator", { onLine: false });
  });
  afterEach(() => {
    endChat();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("signing out ends all of it: messages, words in the box, waiting messages, the channel", async () => {
    const session = chatSession("/app/chat", me);
    session.memory.set("c", thread());
    session.drafts.set("c", "half written");
    session.outbox.add("c", written);
    listenToChat(me.userId, { onSignal: () => {} });
    await vi.advanceTimersByTimeAsync(10);
    expect(unsentChatMessages()).toBe(1);
    const told = vi.fn();
    session.subscribe(told);

    endChat();
    expect(session.memory.size + session.drafts.size + session.outbox.size).toBe(0);
    expect(session.endedAt).not.toBeNull();
    expect(told).toHaveBeenCalled();
    expect(hoisted.dropped).toBe(1);
    expect(unsentChatMessages()).toBe(0);
    // The same person signing in again starts with nothing.
    expect(chatSession("/app/chat", me)).not.toBe(session);
  });

  it("another company's chat ends the first one's", () => {
    const first = chatSession("/app/chat", me);
    first.memory.set("c", thread());
    const second = chatSession("/app/chat", { ...me, organisationId: "o2" });
    expect(second).not.toBe(first);
    expect(first.memory.size).toBe(0);
    expect(first.endedAt).not.toBeNull();
  });

  it("asks before losing a message, and only then", () => {
    expect(mayEndChat()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    chatSession("/app/chat", me).outbox.add("c", written);
    expect(mayEndChat()).toBe(false);
    expect(confirm.mock.calls[0]![0]).toContain("1 chat message hasn't been sent");
  });

  it("a chat missing from the whole list goes, and a refused list takes every chat", () => {
    const session = chatSession("/app/chat", me);
    for (const id of ["a", "b"]) session.memory.set(id, thread());
    session.drafts.set("b", "for b");
    session.keepOnly([summary("a")]);
    expect([...session.memory.keys()]).toEqual(["a"]);
    expect(session.drafts.size).toBe(0);
    session.forgetAll();
    expect(session.memory.size).toBe(0);
  });

  it("a list read that lands after chat ended doesn't bring the number back", async () => {
    let land: (response: Response) => void = () => {};
    vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => (land = resolve)));
    setChatUnread(4);
    const list = () => Response.json({ ok: true, data: [{ id: "a", unread: 4 }] });
    const late = readChatUnread(me);
    endChat();
    expect(chatUnreadNow()).toBe(0);
    land(list());
    await late;
    expect(chatUnreadNow()).toBe(0);
    // One begun afterwards counts.
    const next = readChatUnread(me);
    land(list());
    await next;
    expect(chatUnreadNow()).toBe(4);
  });

  it("a chat let go, or a session ended, while a read was on its way: the mark differs", () => {
    const session = chatSession("/app/chat", me);
    const [a, b] = [session.mark("a"), session.mark("b")];
    session.forget("a");
    expect(session.mark("a")).not.toBe(a);
    expect(session.mark("b")).toBe(b);
    session.forgetAll();
    expect(session.mark("b")).not.toBe(b);
    session.end();
    expect(session.mark("b")).toBe("ended");
  });

  it("a refused message stays to be read, until it is deleted", async () => {
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("fetch", async () =>
      Response.json({ ok: false, code: "MLCH4", message: "That chat isn't there for you." }),
    );
    const { outbox } = chatSession("/app/chat", me);
    outbox.add("c", { ...written, title: "Night team" });
    await vi.advanceTimersByTimeAsync(10);
    expect(outbox.all()).toMatchObject([
      { conversationId: "c", message: { state: "failed", title: "Night team", body: "words" } },
    ]);
    expect(unsentChatMessages()).toBe(1);
    outbox.discard("c", "k");
    expect(unsentChatMessages()).toBe(0);
  });
});

describe("reading a chat again", () => {
  /** A server with `count` messages, some of them removed since. */
  function server(count: number, removed: ReadonlySet<number> = new Set()) {
    const message = (seq: number): ChatMessage => ({
      id: `m${seq}`,
      seq,
      senderId: "a",
      senderName: "Ada Obi",
      mine: false,
      body: removed.has(seq) ? null : `words ${seq}`,
      createdAt: "2026-12-22T10:00:00Z",
      editedAt: null,
      removedAt: removed.has(seq) ? "2026-12-22T11:00:00Z" : null,
    });
    const asked: unknown[] = [];
    const call = async (op: string, input: unknown) => {
      asked.push(input);
      if (op === "open") return { ok: true, data: conversation } as never;
      const { beforeSeq, afterSeq, limit } = input as Record<string, number | undefined>;
      let all = Array.from({ length: count }, (_, i) => message(i + 1));
      if (afterSeq !== undefined) all = all.filter((m) => m.seq > afterSeq).slice(0, limit);
      else all = all.filter((m) => m.seq < (beforeSeq ?? Infinity)).slice(-limit!);
      return { ok: true, data: all } as never;
    };
    return { call, asked, message };
  }
  const read = async (...args: Parameters<typeof readThread>) => {
    const result = await readThread(...args);
    if (!result.ok) throw new Error(result.message);
    return result.data;
  };

  it("400 on screen, message 100 removed: its old words don't stay", async () => {
    const before = server(400);
    const had = thread(Array.from({ length: 400 }, (_, i) => before.message(i + 1)));
    const now = server(400, new Set([100]));
    const next = await read(now.call, "c", () => had, { type: "all" });
    expect(next.messages.some((m) => m.body === "words 100")).toBe(false);
    expect(next.messages[0]!.seq).toBe(151);
    expect(next.messages.at(-1)!.seq).toBe(400);
  });

  it("a plain new message asks only for what is newer", async () => {
    const { call, asked, message } = server(4);
    const had = thread([message(1), message(2), message(3)]);
    const next = await read(call, "c", () => had, { type: "new", signals: 1 });
    expect(next.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4]);
    expect(asked.filter((a) => (a as { limit?: number }).limit)).toEqual([
      { conversationId: "c", afterSeq: 3, limit: 50 },
    ]);
  });

  it("in a group of 1,000 it asks for the message alone, never for its people", async () => {
    const { call, asked, message } = server(4);
    const had = thread([message(1), message(2), message(3)]);
    had.chat = { ...had.chat, peopleCount: 1000 };
    const next = await read(call, "c", () => had, { type: "new", signals: 1 });
    expect(next.messages).toHaveLength(4);
    expect(asked).toEqual([{ conversationId: "c", afterSeq: 3, limit: 50 }]);
    // Read whole, as every 2 minutes, its people come too.
    asked.length = 0;
    await read(call, "c", () => next, { type: "all" });
    expect(asked).toHaveLength(2);
  });

  it("one's own message, already on screen, still counts as the new one", async () => {
    const { call, asked, message } = server(4);
    const had = { ...thread([message(1), message(2), message(3), message(4)]), readTo: 3 };
    await read(call, "c", () => had, { type: "new", signals: 1 });
    expect(asked).toHaveLength(2);
  });

  it("a removal among the signals reads everything on screen again", async () => {
    const { call, message } = server(4, new Set([2]));
    const had = thread([1, 2, 3].map((seq) => ({ ...message(seq), body: "old", removedAt: null })));
    const next = await read(call, "c", () => had, { type: "new", signals: 2 });
    expect(next.messages.find((m) => m.seq === 2)?.body).toBeNull();
    expect(next.readTo).toBe(4);
  });
});

describe("an edit, and a message that came before its own signal", () => {
  it("the late signal reads everything again, so the edit isn't missed", async () => {
    const message = (seq: number, body: string) => ({ id: `m${seq}`, seq, body }) as ChatMessage;
    const server = [message(1, "edited"), message(2, "new")];
    const call = async (op: string, input: unknown) => {
      const { afterSeq = 0 } = input as { afterSeq?: number };
      const data = op === "open" ? conversation : server.filter((m) => m.seq > afterSeq);
      return { ok: true, data } as never;
    };
    let had = thread([message(1, "first words")]);
    // One signal, the edit's; one new message, whose signal is still on its way.
    for (const expected of ["first words", "edited"]) {
      const result = await readThread(call, "c", () => had, { type: "new", signals: 1 });
      if (!result.ok) throw new Error(result.message);
      had = result.data;
      expect(had.messages.map((m) => m.body)).toEqual([expected, "new"]);
    }
  });
});

describe("a read that failed", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("is tried again after 3 seconds, then with longer pauses, up to a minute", async () => {
    const at: number[] = [];
    const begun = Date.now();
    const own = retries(() => {
      at.push((Date.now() - begun) / 1_000);
      own.failed();
    });
    own.failed();
    own.failed();
    await vi.advanceTimersByTimeAsync(220_000);
    expect(at).toEqual([3, 9, 21, 45, 93, 153, 213]);
    own.worked();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(at).toHaveLength(7);
    own.failed();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(at).toHaveLength(8);
    own.stop();
  });
});

describe("signals that come fast", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("read at once, then once a second", async () => {
    const work = vi.fn(async () => {});
    const go = paced(work);
    go();
    await vi.advanceTimersByTimeAsync(0);
    expect(work).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 20; i += 1) go();
    await vi.advanceTimersByTimeAsync(900);
    expect(work).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(work).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(work).toHaveBeenCalledTimes(2);
  });
});

describe("a message to 1,000 people (slice 14.7)", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("the list is read a random moment later, and at most once in 10 seconds", async () => {
    const at: number[] = [];
    const begun = Date.now();
    const crowd = spread(
      () => at.push((Date.now() - begun) / 1000),
      () => 0.5,
    );
    // A message every 3 seconds for a minute.
    for (let i = 0; i < 20; i += 1) {
      crowd.ask();
      await vi.advanceTimersByTimeAsync(3_000);
    }
    expect(at[0]).toBe(2.5);
    for (let i = 1; i < at.length; i += 1) expect(at[i]! - at[i - 1]!).toBeGreaterThanOrEqual(10);
    expect(at.length).toBeLessThanOrEqual(5);
  });

  it("a read for something else takes its place", async () => {
    const run = vi.fn();
    const crowd = spread(run, () => 0);
    crowd.done();
    crowd.ask();
    await vi.advanceTimersByTimeAsync(9_000);
    crowd.done();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(run).not.toHaveBeenCalled();
  });

  it("a page hidden and shown again still hears the next one", async () => {
    const run = vi.fn();
    const crowd = spread(run, () => 0);
    crowd.ask();
    crowd.stop();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(run).not.toHaveBeenCalled();
    crowd.ask();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("only for the groups the app fills", () => {
    expect(["team", "site", "department", "project"].every((k) => isCrowd(k as never))).toBe(true);
    expect([isCrowd("direct"), isCrowd("group"), isCrowd(undefined)]).toEqual([
      false,
      false,
      false,
    ]);
  });
});
