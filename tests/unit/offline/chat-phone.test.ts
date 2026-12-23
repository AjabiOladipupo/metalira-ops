/**
 * Slice 14.2, the security re-check: a saved chat keeps the mark of its own answer, losing access is
 * seen when the app is looked at again, and an accepted invite clears what the phone kept.
 */
import "fake-indexeddb/auto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invite = vi.hoisted(() => ({ digest: "" }));
vi.mock("@/server/identity/worker-actions", () => ({
  acceptWorkerInvite: () => Promise.reject(Object.assign(new Error(), { digest: invite.digest })),
}));

import { acceptInvite } from "@/app/m/invite/[token]/accept-invite";
import { chatCall, forgetAnswers } from "@/components/chat/chat-client";
import { ChatPhone } from "@/components/chat/chat-phone";
import { chatSession } from "@/components/chat/chat-session";
import type { ChatSummary } from "@/lib/chat-types";
import type { IdCardFace } from "@/lib/id-cards";
import { deleteChatPhone, readSavedChats, saveChats } from "@/lib/offline/chat-store";
import { saveIdCard, savedIdCard } from "@/lib/offline/id-card";

const ORG = "0b6f8a8e-2c4e-4d4f-9a39-0d6a2f2b8a01";
const me = { organisationId: ORG, userId: "6f1c3a52-9b0e-4c7e-8d0a-4d8f7c6b5a01" };
const CAN = { canSend: true, canMakeGroups: false };
const list = [{ id: "c", lastSeq: 1 } as ChatSummary];

/** The server: one chat with one message, and how long each answer takes. */
let body: string | null;
let refused: string | null;
let wait: Record<string, Promise<void> | undefined>;

beforeEach(() => {
  body = "the code is 4417";
  refused = null;
  wait = {};
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const op = url.split("/").at(-1)!;
    const { have } = JSON.parse(String(init.body)) as { have?: string };
    const data = op === "messages" ? [{ id: "m1", seq: 1, body }] : { id: "c", lastSeq: 1 };
    const tag = JSON.stringify(data);
    await wait[op];
    if (refused) return Response.json({ ok: false, code: refused, message: "No." });
    return Response.json(have === tag ? { ok: true, same: true } : { ok: true, data, tag });
  });
});
afterEach(async () => {
  forgetAnswers();
  await deleteChatPhone(me);
  vi.unstubAllGlobals();
});

const savedBody = async () => (await readSavedChats(me))?.threads.get("c")?.messages[0]?.body;
const catchUp = (phone: ChatPhone) =>
  phone.catchUp({ reader: () => () => {}, onRefused: () => {} });

describe("chat on the phone", () => {
  it("keeps the mark of the words it saved, not of another read that finished meanwhile", async () => {
    const phone = new ChatPhone("/m/chat", me);
    await phone.saveList(list, CAN, Date.now(), "all");
    // This read has the words already, and waits for the chat's people.
    let go = () => {};
    wait.open = new Promise((done) => (go = done));
    const slow = catchUp(phone);
    await new Promise((done) => setTimeout(done, 50));
    // The message is removed, and the screen reads the chat again.
    body = null;
    await chatCall("/m/chat", me, "messages", { conversationId: "c", limit: 50 });
    go();
    await slow;
    await vi.waitFor(async () => expect(await savedBody()).toBe("the code is 4417"));

    // The next time every chat is read again, the removal arrives.
    wait = {};
    await new Promise((done) => setTimeout(done, 5));
    await phone.saveList(list, CAN, Date.now(), "all");
    await catchUp(phone);
    await vi.waitFor(async () => expect(await savedBody()).toBeNull());
  });

  it("looked at again: only the server's no is a no", async () => {
    const phone = new ChatPhone("/m/chat", me);
    await phone.saveList(list, CAN, Date.now(), "all");
    expect(await phone.mayStillRead()).toBe(true);
    refused = "failed";
    expect(await phone.mayStillRead()).toBe(true);
    refused = "closed";
    expect(await phone.mayStillRead()).toBe(false);
  });
});

describe("someone taken out of a chat", () => {
  const ids = async () => (await readSavedChats(me))?.chats.map((c) => c.id);
  const both = [list[0]!, { id: "d", lastSeq: 1 } as ChatSummary];

  it("a refused message takes that chat off the phone at once, before any list is read", async () => {
    vi.stubGlobal("window", { addEventListener() {} });
    vi.stubGlobal("document", { visibilityState: "visible", addEventListener() {} });
    vi.stubGlobal("navigator", { onLine: true });
    const session = chatSession("/m/chat", me, (base, who) => new ChatPhone(base, who));
    try {
      await session.phone!.saveList(both, CAN, Date.now(), "all");
      expect(await ids()).toEqual(["c", "d"]);
      const send = (code: string) => {
        refused = code;
        session.outbox.add("c", {
          key: crypto.randomUUID(),
          body: "On my way",
          afterSeq: 1,
          at: new Date().toISOString(),
        });
      };
      // Too many this minute: still theirs to read.
      send("MLCH6");
      await vi.waitFor(() => expect(session.outbox.of("c").at(-1)!.state).toBe("failed"));
      expect(await ids()).toEqual(["c", "d"]);
      send("MLCH4");
      await vi.waitFor(async () => expect(await ids()).toEqual(["d"]));
    } finally {
      session.end();
    }
  });

  it("the list the server drew takes off what it leaves out", async () => {
    const phone = new ChatPhone("/m/chat", me);
    await phone.saveList(both, CAN, Date.now(), "all");
    phone.keepOnly(["d", "new"]);
    await vi.waitFor(async () => expect(await ids()).toEqual(["d"]));
  });
});

describe("an invite accepted on a phone someone used before", () => {
  it("clears their saved chats and ID card, and nothing when it wasn't accepted", async () => {
    const holder = { organisationId: ORG, workerId: me.userId };
    const phone = new ChatPhone("/m/chat", me);
    await phone.saveList(list, CAN, Date.now(), "all");
    await saveIdCard(holder, {
      face: {} as IdCardFace,
      validUntil: "2099-01-01",
      checkedAt: new Date().toISOString(),
      timeZone: "Africa/Lagos",
    });
    const card = () => savedIdCard(holder, "2026-12-22");
    expect(await card()).not.toBeNull();

    invite.digest = "123";
    await expect(acceptInvite(null, new FormData())).rejects.toThrow();
    expect(await readSavedChats(me)).not.toBeNull();
    expect(await card()).not.toBeNull();

    invite.digest = "NEXT_REDIRECT;push;/m;307;";
    await new Promise((done) => setTimeout(done, 5));
    await expect(acceptInvite(null, new FormData())).rejects.toThrow();
    await vi.waitFor(async () => {
      expect(await readSavedChats(me)).toBeNull();
      expect(await card()).toBeNull();
    });
    // A page of theirs still open can't bring them back.
    await saveChats(me, list, CAN, Date.now());
    expect(await readSavedChats(me)).toBeNull();
  });
});
