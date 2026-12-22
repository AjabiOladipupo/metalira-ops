import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { chatCall, NO_ANSWER, SIGNED_OUT } from "@/components/chat/chat-client";
import { ChatOutbox, type OutboxKeeper, type SendCall } from "@/components/chat/chat-outbox";

/** Slice 14.1: a message is sent once, in order, and never lost without a word. */

const at = "2026-12-22T10:00:00Z";
const written = (key: string) => ({ key, body: `words ${key}`, afterSeq: 0, at });
const saved = { ok: true as const, data: { id: "m", seq: 1, createdAt: at, repeated: false } };
const nothing = { ok: false as const, code: NO_ANSWER, message: "" };

describe("the outbox", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const settle = () => vi.advanceTimersByTimeAsync(0);

  it("sends one at a time and in order", async () => {
    const keys: string[] = [];
    let release = () => {};
    const send: SendCall = (input) => {
      keys.push(input.clientKey);
      return new Promise((resolve) => (release = () => resolve(saved)));
    };
    const outbox = new ChatOutbox(send);
    outbox.add("c", written("1"));
    outbox.add("c", written("2"));
    await settle();
    expect(keys).toEqual(["1"]);
    release();
    await settle();
    expect(keys).toEqual(["1", "2"]);
    release();
    await settle();
    expect(outbox.size).toBe(0);
  });

  it("no answer: waits, then sends again with the same key", async () => {
    const send = vi.fn<SendCall>().mockResolvedValueOnce(nothing).mockResolvedValue(saved);
    const outbox = new ChatOutbox(send);
    const sent = vi.fn();
    outbox.onSent(sent);
    outbox.add("c", written("1"));
    await settle();
    expect(outbox.of("c")).toMatchObject([{ key: "1", state: "waiting" }]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(send.mock.calls.map(([input]) => input.clientKey)).toEqual(["1", "1"]);
    expect(sent).toHaveBeenCalledOnce();
    expect(outbox.of("c")).toEqual([]);
  });

  it("no network: nothing is called until it is back", async () => {
    let online = false;
    const send = vi.fn<SendCall>().mockResolvedValue(saved);
    const outbox = new ChatOutbox(send, () => online);
    outbox.add("c", written("1"));
    await settle();
    expect(send).not.toHaveBeenCalled();
    expect(outbox.of("c")[0]?.state).toBe("waiting");
    online = true;
    outbox.wake();
    await settle();
    expect(send).toHaveBeenCalledOnce();
  });

  it("a refusal stops that message with its reason, and lets the next one go", async () => {
    const send = vi
      .fn<SendCall>()
      .mockResolvedValueOnce({ ok: false, code: "MLCH6", message: "Wait a minute." })
      .mockResolvedValue(saved);
    const outbox = new ChatOutbox(send);
    outbox.add("c", written("1"));
    outbox.add("c", written("2"));
    await settle();
    expect(outbox.of("c")).toMatchObject([{ key: "1", state: "failed", error: "Wait a minute." }]);
    outbox.retry("c", "1");
    await settle();
    expect(outbox.size).toBe(0);
    expect(send.mock.calls.map(([input]) => input.clientKey)).toEqual(["1", "2", "1"]);
  });

  it("closed for someone else: nothing more is sent", async () => {
    const send = vi.fn<SendCall>().mockResolvedValue(nothing);
    const outbox = new ChatOutbox(send);
    outbox.add("c", written("1"));
    await settle();
    outbox.close();
    outbox.wake();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledOnce();
    expect(outbox.size).toBe(0);
  });
});

describe("one call", () => {
  const me = { organisationId: "o", userId: "u" };
  const call = (response: () => Promise<Response>) =>
    chatCall("/m/chat", me, "send", { body: "x" }, response as typeof fetch);

  it("says who the page was drawn for, in the body", async () => {
    const fetcher = vi.fn(async () => Response.json({ ok: true, data: 1 }));
    await chatCall("/m/chat", me, "send", { body: "x" }, fetcher as unknown as typeof fetch);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/m/chat/api/send");
    expect(JSON.parse(init.body as string)).toEqual({ as: "o:u", input: { body: "x" } });
  });

  it("a broken line, a broken server and the update page are no answer; a redirect is signed out", async () => {
    const down = async (): Promise<Response> => Promise.reject(new TypeError("offline"));
    expect(await call(down)).toMatchObject({ ok: false, code: NO_ANSWER });
    expect(await call(async () => new Response("<html>", { status: 503 }))).toMatchObject({
      code: NO_ANSWER,
    });
    expect(await call(async () => new Response("<html>"))).toMatchObject({ code: NO_ANSWER });
    expect(await call(async () => new Response(null, { status: 307 }))).toMatchObject({
      code: SIGNED_OUT,
    });
  });
});

describe("the outbox of a phone that keeps messages (slice 14.2)", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const keeper = () => ({
    put: vi.fn<OutboxKeeper["put"]>().mockResolvedValue(),
    drop: vi.fn<OutboxKeeper["drop"]>().mockResolvedValue(),
    mayStillSend: vi.fn<OutboxKeeper["mayStillSend"]>().mockResolvedValue({ ok: true, data: {} }),
  });
  const kept = (key: string) => ({
    conversationId: "c",
    message: { ...written(key), state: "waiting" as const, kept: true },
  });

  it("keeps a message before it goes and lets go of it once it is saved", async () => {
    const phone = keeper();
    const outbox = new ChatOutbox(vi.fn<SendCall>().mockResolvedValue(nothing), () => true, phone);
    outbox.add("c", written("1"));
    expect(phone.put).toHaveBeenCalledTimes(1);
    await settle();
    expect(outbox.of("c")).toMatchObject([{ key: "1", state: "waiting", kept: true }]);
    expect(outbox.atRisk).toBe(0);
    expect(phone.drop).not.toHaveBeenCalled();
  });

  it("a phone that can't keep it: it still goes, and closing the page would lose it", async () => {
    const phone = { ...keeper(), put: vi.fn().mockRejectedValue(new Error("full")) };
    const outbox = new ChatOutbox(vi.fn<SendCall>().mockResolvedValue(nothing), () => true, phone);
    outbox.add("c", written("1"));
    await settle();
    expect(outbox.atRisk).toBe(1);
  });

  it("from last time: asks once whether they are still in the chat, then sends in order", async () => {
    const phone = keeper();
    const send = vi.fn<SendCall>().mockResolvedValue(saved);
    const outbox = new ChatOutbox(send, () => true, phone);
    outbox.restore([kept("1"), kept("2")]);
    outbox.add("c", written("3"));
    await settle();
    expect(phone.mayStillSend.mock.calls).toEqual([["c"]]);
    expect(send.mock.calls.map(([input]) => input.clientKey)).toEqual(["1", "2", "3"]);
    expect(phone.drop.mock.calls.flat()).toEqual(["1", "2", "3"]);
  });

  it("no longer in the chat: nothing is sent, and it says why, also next time", async () => {
    const phone = keeper();
    phone.mayStillSend.mockResolvedValue({ ok: false, code: "MLCH3", message: "Not yours now." });
    const send = vi.fn<SendCall>().mockResolvedValue(saved);
    const outbox = new ChatOutbox(send, () => true, phone);
    outbox.restore([kept("1")]);
    await settle();
    expect(send).not.toHaveBeenCalled();
    expect(outbox.of("c")).toMatchObject([{ state: "failed", error: "Not yours now." }]);
    expect(phone.put.mock.calls[0]![1]).toMatchObject({ key: "1", error: "Not yours now." });
  });

  it("a sign-in that ended is not a refusal to remember", async () => {
    const phone = keeper();
    phone.mayStillSend.mockResolvedValue({ ok: false, code: SIGNED_OUT, message: "Sign in." });
    const outbox = new ChatOutbox(vi.fn<SendCall>(), () => true, phone);
    outbox.restore([kept("1")]);
    await settle();
    expect(phone.put).not.toHaveBeenCalled();
    expect(phone.drop).not.toHaveBeenCalled();
  });
});
