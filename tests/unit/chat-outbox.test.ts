import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { chatCall, NO_ANSWER, SIGNED_OUT } from "@/components/chat/chat-client";
import { ChatOutbox, type SendCall } from "@/components/chat/chat-outbox";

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
